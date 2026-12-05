const mongoose = require("mongoose");

const refundRequestSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    pool: { type: mongoose.Schema.Types.ObjectId, ref: "RoomSharePool" },
    participant: { type: mongoose.Schema.Types.ObjectId },
    amount: { type: Number, required: true, min: 1 },
    providerRefundId: { type: String, default: null },
    status: { type: String, enum: ["pending", "processed", "failed"], default: "pending" },
    leaseUntil: { type: Date, default: null },
    nextAttemptAt: { type: Date, default: Date.now }
}, { timestamps: true });

refundRequestSchema.index({ status: 1, nextAttemptAt: 1, leaseUntil: 1 });

module.exports = mongoose.model("RefundRequest", refundRequestSchema);

