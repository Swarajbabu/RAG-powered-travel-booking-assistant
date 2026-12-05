const mongoose = require("mongoose");
const Booking = require("../models/booking");
const { enqueueRefund, refundableAmount } = require("./refunds");

function cancelBooking(bookingId, { actor, reason, administrator = false }) {
    return mongoose.connection.transaction(async (session) => {
        const booking = await Booking.findById(bookingId).session(session).populate("listing", "owner");
        if (!booking) return { status: "missing" };
        const guest = booking.guest.equals(actor);
        const host = Boolean(booking.listing?.owner?.equals(actor));
        if (!guest && !host && !administrator) return { status: "forbidden" };
        if (booking.isSharedBooking) return { status: "shared", poolId: booking.roomSharePool };
        if (booking.status === "cancelled") return { status: "cancelled", alreadyClosed: true };

        const now = new Date();
        if (!administrator && guest && booking.checkIn <= now) return { status: "check_in_passed" };

        const previousStatus = booking.status;
        const amount = booking.paymentId
            ? refundableAmount(booking.totalPrice, booking.checkIn, now, administrator || host)
            : 0;
        const refundId = await enqueueRefund({ paymentId: booking.paymentId, amount, booking: booking._id }, session);
        booking.set({
            status: "cancelled",
            cancellationReason: reason,
            cancelledBy: actor,
            cancelledAt: now,
            expiresAt: null,
            refundStatus: refundId ? "pending" : "not_applicable",
            refundAmount: amount / 100
        });
        await booking.save({ session });
        return { status: "cancelled", previousStatus, refundId, amount, guest, listingId: booking.listing?._id };
    });
}

module.exports = { cancelBooking };

