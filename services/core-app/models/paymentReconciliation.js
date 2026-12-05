const mongoose = require("mongoose");

const paymentReconciliationSchema = new mongoose.Schema({
    _id: { type: String, required: true },
    orderId: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, required: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    roomSharePool: { type: mongoose.Schema.Types.ObjectId, ref: "RoomSharePool" },
    reason: { type: String, required: true },
    resolvedAt: { type: Date, default: null }
}, { timestamps: true });

paymentReconciliationSchema.index({ resolvedAt: 1, createdAt: 1 });

module.exports = mongoose.model("PaymentReconciliation", paymentReconciliationSchema);

