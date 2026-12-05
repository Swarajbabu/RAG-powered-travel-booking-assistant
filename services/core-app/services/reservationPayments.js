const { createHmac, timingSafeEqual } = require("node:crypto");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const PaymentReconciliation = require("../models/paymentReconciliation");
const { hasReservationConflict, isBookableListing, withListingReservation } = require("./reservations");

function hasActiveHold(reservation, statuses) {
    return statuses.includes(reservation.status) && (!reservation.expiresAt || reservation.expiresAt > new Date());
}

function validSignature(secret, payload, signature) {
    if (!secret || typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
    const digest = createHmac("sha256", secret).update(payload).digest();
    return timingSafeEqual(digest, Buffer.from(signature, "hex"));
}

function isCapturedPayment(payment) {
    return payment?.status === "captured"
        && typeof payment.id === "string" && Boolean(payment.id)
        && typeof payment.order_id === "string" && Boolean(payment.order_id)
        && Number.isSafeInteger(payment.amount) && payment.amount > 0
        && typeof payment.currency === "string";
}

function matchesPrice(payment, total) {
    return payment.currency === "INR" && payment.amount === Math.round(total * 100);
}

async function flagForReconciliation(payment, reference, reason, session) {
    await PaymentReconciliation.updateOne(
        { _id: payment.id },
        {
            $setOnInsert: {
                ...reference,
                orderId: payment.order_id,
                amount: payment.amount,
                currency: payment.currency,
                reason
            }
        },
        { session, upsert: true }
    );
    return { status: "reconciliation" };
}

async function finalizeBookingPayment(bookingId, payment) {
    if (!isCapturedPayment(payment)) return { status: "awaiting_capture" };
    const before = await Booking.findOne({ _id: bookingId, isSharedBooking: { $ne: true } }).select("listing");
    if (!before) return { status: "unmatched" };

    return withListingReservation(before.listing, async ({ listing, session }) => {
        const booking = await Booking.findById(bookingId).session(session);
        if (booking?.razorpayOrderId !== payment.order_id) return { status: "unmatched" };
        if (booking.paymentId === payment.id) return { status: "already_recorded" };

        const reference = { booking: booking._id };
        if (!matchesPrice(payment, booking.totalPrice)) {
            return flagForReconciliation(payment, reference, "amount_or_currency_mismatch", session);
        }
        if (booking.paymentId || !hasActiveHold(booking, ["pending"]) || !isBookableListing(listing)) {
            return flagForReconciliation(payment, reference, "booking_unavailable", session);
        }
        if (await hasReservationConflict({
            listingId: listing._id,
            checkIn: booking.checkIn,
            checkOut: booking.checkOut,
            bookingId,
            session
        })) {
            return flagForReconciliation(payment, reference, "reservation_conflict", session);
        }

        booking.set({ status: "confirmed", paymentId: payment.id, expiresAt: null });
        await booking.save({ session });
        return { status: "confirmed", bookingId: booking._id };
    }, { allowMissing: true });
}

async function finalizeRoomSharePayment(poolId, payment) {
    if (!isCapturedPayment(payment)) return { status: "awaiting_capture" };
    const before = await RoomSharePool.findById(poolId).select("listing");
    if (!before?.listing) return { status: "unmatched" };

    return withListingReservation(before.listing, async ({ listing, session }) => {
        const pool = await RoomSharePool.findById(poolId).session(session);
        const participant = pool?.participants.find((entry) => entry.razorpayOrderId === payment.order_id);
        if (!participant || !pool.listing?.equals(before.listing)) return { status: "unmatched" };
        if (participant.paymentId === payment.id) return { status: "already_recorded" };

        const reference = { roomSharePool: pool._id };
        if (!matchesPrice(payment, participant.amountDue)) {
            return flagForReconciliation(payment, reference, "amount_or_currency_mismatch", session);
        }
        if (participant.joinStatus !== "accepted" || participant.paymentId
            || !hasActiveHold(pool, ["locked", "partially_booked"]) || !isBookableListing(listing)) {
            return flagForReconciliation(payment, reference, "room_share_unavailable", session);
        }
        if (await hasReservationConflict({
            listingId: listing._id,
            checkIn: pool.checkIn,
            checkOut: pool.checkOut,
            poolId,
            session
        })) {
            return flagForReconciliation(payment, reference, "reservation_conflict", session);
        }

        participant.set({ paymentStatus: "paid", paymentId: payment.id });
        const accepted = pool.participants.filter((entry) => entry.joinStatus === "accepted");
        const allPaid = accepted.length >= 2 && accepted.every((entry) => entry.paymentStatus === "paid");

        if (allPaid && !pool.booking) {
            const booking = new Booking({
                listing: pool.listing,
                guest: pool.initiator,
                checkIn: pool.checkIn,
                checkOut: pool.checkOut,
                guests: accepted.length,
                specialRequests: `Shared stay split among ${accepted.length} solo travellers`,
                basePrice: pool.basePrice,
                taxAmount: pool.taxAmount,
                totalPrice: pool.totalPrice,
                status: "confirmed",
                isSharedBooking: true,
                roomSharePool: pool._id
            });
            await booking.save({ session });
            pool.set({ booking: booking._id, status: "confirmed", expiresAt: null });
        } else {
            pool.status = "partially_booked";
        }
        await pool.save({ session });
        return { status: allPaid ? "confirmed" : "partially_booked" };
    }, { allowMissing: true });
}

module.exports = {
    finalizeBookingPayment,
    finalizeRoomSharePayment,
    hasActiveHold,
    isCapturedPayment,
    validSignature
};

