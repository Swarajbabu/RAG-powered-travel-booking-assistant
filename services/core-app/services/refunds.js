const { createHash } = require("node:crypto");
const mongoose = require("mongoose");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const RefundRequest = require("../models/refundRequest");
const logger = require("../config/logger");

const HOUR_MS = 60 * 60 * 1000;

function refundableAmount(total, checkIn, cancelledAt, fullRefund) {
    const amount = Math.round(total * 100);
    const hours = (checkIn - cancelledAt) / HOUR_MS;
    if (fullRefund || hours > 48) return amount;
    if (hours >= 24) return Math.round(amount / 2);
    return 0;
}

async function enqueueRefund({ paymentId, amount, booking, pool, participant }, session) {
    if (!paymentId || amount <= 0) return null;
    await RefundRequest.updateOne(
        { _id: paymentId },
        { $setOnInsert: { amount, booking, pool, participant } },
        { session, upsert: true }
    );
    return paymentId;
}

async function requestRefund(provider, refund) {
    if (refund.providerRefundId) return provider.refunds.fetch(refund.providerRefundId);

    const receipt = `wl_${createHash("sha256").update(refund._id).digest("hex").slice(0, 32)}`;
    try {
        return await provider.payments.refund(refund._id, { amount: refund.amount, receipt });
    } catch (error) {
        const response = await provider.payments.fetchMultipleRefund(refund._id, { count: 100 }).catch(() => null);
        const existing = response?.items?.find((entry) => entry.receipt === receipt);
        if (existing) return existing;
        throw error;
    }
}

async function processRefund(provider, paymentId) {
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 2 * 60 * 1000);
    const request = await RefundRequest.findOneAndUpdate(
        {
            _id: paymentId,
            status: { $in: ["pending", "failed"] },
            nextAttemptAt: { $lte: now },
            $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }]
        },
        { $set: { leaseUntil } },
        { returnDocument: "after" }
    );
    if (!request) return;

    let refund;
    let transientError = false;
    try {
        refund = await requestRefund(provider, request);
        if (!refund?.id) throw new Error("Refund provider returned no refund ID.");
    } catch {
        transientError = true;
        logger.warn("Refund attempt could not be confirmed and remains queued.");
    }

    const status = refund?.status === "processed"
        ? "processed"
        : (refund?.status === "failed" ? "failed" : (transientError ? "pending" : "pending"));
    const refundId = refund?.id || request.providerRefundId;
    const nextAttemptAt = new Date(Date.now() + (transientError || status === "failed" ? 15 * 60 * 1000 : 5 * 60 * 1000));

    await mongoose.connection.transaction(async (session) => {
        const saved = await RefundRequest.updateOne(
            { _id: paymentId, leaseUntil },
            { $set: { status, providerRefundId: refundId, leaseUntil: null, nextAttemptAt } },
            { session }
        );
        if (saved.matchedCount === 0) return;

        if (request.booking) {
            await Booking.updateOne(
                { _id: request.booking, status: "cancelled", paymentId },
                { $set: { refundStatus: status, refundId, refundAmount: request.amount / 100 } },
                { session }
            );
        } else {
            const fields = {
                "participants.$.refundStatus": status,
                "participants.$.refundId": refundId,
                "participants.$.refundAmount": request.amount / 100
            };
            if (status === "processed") fields["participants.$.paymentStatus"] = "refunded";
            await RoomSharePool.updateOne(
                { _id: request.pool, participants: { $elemMatch: { _id: request.participant, paymentId } } },
                { $set: fields },
                { session }
            );
        }
    });
    return status;
}

module.exports = { enqueueRefund, processRefund, refundableAmount };

