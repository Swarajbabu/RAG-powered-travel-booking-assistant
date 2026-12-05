const mongoose = require("mongoose");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const { enqueueRefund, refundableAmount } = require("./refunds");

function cancelRoomShare(poolId, { actorId = null, reason, expired = false, administrator = false }) {
    return mongoose.connection.transaction(async (session) => {
        const pool = await RoomSharePool.findById(poolId).session(session);
        if (!pool) return { status: "missing" };

        const now = new Date();
        if (expired && (!["locked", "partially_booked"].includes(pool.status) || !pool.expiresAt || pool.expiresAt > now)) {
            return { status: "skipped" };
        }
        if (!expired && !administrator && !pool.initiator.equals(actorId)) {
            const canCancel = ["locked", "partially_booked"].includes(pool.status) && pool.participants.some(
                (entry) => entry.user.equals(actorId) && entry.joinStatus === "accepted" && entry.paymentStatus === "paid"
            );
            if (!canCancel) return { status: "forbidden" };
        }
        if (["cancelled", "expired"].includes(pool.status)) return { status: pool.status, alreadyClosed: true };
        if (!administrator && pool.status === "confirmed" && pool.checkIn <= now) return { status: "check_in_passed" };

        const previousStatus = pool.status;
        const refundIds = [];
        for (const participant of pool.participants) {
            if (participant.paymentStatus !== "paid" || !participant.paymentId) continue;
            const amount = refundableAmount(participant.amountDue, pool.checkIn, now, previousStatus !== "confirmed" || administrator);
            const refundId = await enqueueRefund({
                paymentId: participant.paymentId, amount, pool: pool._id, participant: participant._id
            }, session);
            participant.set({ refundStatus: refundId ? "pending" : "not_applicable", refundAmount: amount / 100 });
            if (refundId) refundIds.push(refundId);
        }

        if (pool.booking) {
            await Booking.updateOne(
                { _id: pool.booking, roomSharePool: pool._id },
                { $set: { status: "cancelled", cancellationReason: reason, cancelledBy: actorId, cancelledAt: now } },
                { session }
            );
        }
        pool.set({
            status: expired ? "expired" : "cancelled",
            cancellationReason: reason,
            cancelledBy: actorId,
            cancelledAt: now,
            expiresAt: null
        });
        await pool.save({ session });

        return { status: pool.status, previousStatus, refundIds };
    });
}

module.exports = { cancelRoomShare };

