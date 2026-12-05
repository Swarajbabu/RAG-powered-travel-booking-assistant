const path = require("node:path");
const mongoose = require("mongoose");
const RoomSharePool = require("../models/roomShare");
const RefundRequest = require("../models/refundRequest");
const PaymentReconciliation = require("../models/paymentReconciliation");
const { getRazorpayInstance } = require("../utils/bookingHelpers");
const { cancelRoomShare } = require("../services/roomShareCancellation");
const { processRefund } = require("../services/refunds");
const logger = require("../config/logger");

async function runReconciliationCycle({ client = null } = {}) {
    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
        return { skipped: true, expiredPools: 0, refunds: 0, outstanding: 0 };
    }

    const razorpay = client || getRazorpayInstance();
    const now = new Date();

    const expiredPools = await RoomSharePool.find({
        status: { $in: ["locked", "partially_booked"] },
        expiresAt: { $lte: now }
    }).select("_id").sort({ expiresAt: 1 }).limit(100);
    for (const pool of expiredPools) {
        await cancelRoomShare(pool._id, { reason: "Room-share payment hold expired.", expired: true });
    }

    const refunds = await RefundRequest.find({
        status: { $in: ["pending", "failed"] },
        nextAttemptAt: { $lte: new Date() },
        $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }]
    }).select("_id").sort({ nextAttemptAt: 1 }).limit(100);
    for (const refund of refunds) {
        await processRefund(razorpay, refund._id);
    }

    const outstanding = await PaymentReconciliation.countDocuments({ resolvedAt: null });
    return {
        skipped: false,
        expiredPools: expiredPools.length,
        refunds: refunds.length,
        outstanding
    };
}

async function reconcilePayments() {
    require("dotenv").config({ path: path.resolve(__dirname, "../../../.env") });
    if (!process.env.MONGODB_ATLAS || !process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
        throw new Error("MongoDB and Razorpay settings are required.");
    }

    await mongoose.connect(process.env.MONGODB_ATLAS, { serverSelectionTimeoutMS: 10000 });
    const summary = await runReconciliationCycle();
    logger.info(
        `Checked ${summary.expiredPools} expired holds and ${summary.refunds} queued refunds. ${summary.outstanding} captures need staff reconciliation.`
    );
    return summary;
}

if (require.main === module) {
    reconcilePayments()
        .catch((error) => {
            console.error(`Payment reconciliation stopped (${error.name}).`);
            process.exitCode = 1;
        })
        .finally(() => mongoose.disconnect());
}

module.exports = { reconcilePayments, runReconciliationCycle };
