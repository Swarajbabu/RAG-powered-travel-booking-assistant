const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const ExpressError = require("../utils/ExpressError");
const emailTransporter = require("../config/email");
const logger = require("../config/logger");
const {
    PENDING_BOOKING_TTL_MS,
    getRazorpayInstance,
    calculateBookingPricing
} = require("../utils/bookingHelpers");

function getTodayUtcMidnight() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function maskEmail(email) {
    const str = String(email || "").trim();
    const at = str.indexOf("@");
    if (at <= 1) return "***";
    return `${str.slice(0, 2)}***${str.slice(at)}`;
}
const {
    getReservedDates,
    hasReservationConflict,
    isBookableListing,
    withListingReservation
} = require("../services/reservations");
const {
    finalizeBookingPayment,
    finalizeRoomSharePayment,
    hasActiveHold,
    isCapturedPayment,
    validSignature
} = require("../services/reservationPayments");

const { cancelBooking } = require("../services/bookingCancellation");
const { processRefund } = require("../services/refunds");
const razorpayInstance = getRazorpayInstance();

async function sendBookingConfirmationEmail(bookingId) {
    try {
        const booking = await Booking.findById(bookingId).populate("listing").populate("guest");
        if (!booking || !booking.guest || !booking.guest.email) return;

        const mailOptions = {
            from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
            to: booking.guest.email,
            subject: "Booking Confirmed! - Wanderlust",
            text: `Hello ${booking.guest.username},\n\nYour booking for "${booking.listing.title}" is confirmed!\n\nDetails:\nCheck-In: ${new Date(booking.checkIn).toLocaleDateString("en-IN")}\nCheck-Out: ${new Date(booking.checkOut).toLocaleDateString("en-IN")}\nTotal Price: Rs. ${booking.totalPrice.toLocaleString("en-IN")}\nStatus: Confirmed\n\nThank you for choosing Wanderlust!\n\nBest regards,\nThe Wanderlust Team`,
        };

        await emailTransporter.sendMail(mailOptions);
        logger.info(`Booking confirmation email sent to ${maskEmail(booking.guest.email)} for booking ${bookingId}`);
    } catch (err) {
        logger.error(`Failed to send booking confirmation email for booking ${bookingId}: ${err.message}`);
    }
}

async function sendBookingCancellationEmail(bookingId, cancellationReason, amount) {
    try {
        const booking = await Booking.findById(bookingId).populate("listing").populate("guest");
        if (!booking || !booking.guest || !booking.guest.email) return;

        let refundText = "";
        if (amount > 0) {
            refundText = `\n\nRefund requested: Rs. ${(amount / 100).toLocaleString("en-IN")}. Check My Bookings for its latest status.`;
        }

        const mailOptions = {
            from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
            to: booking.guest.email,
            subject: "Booking Cancelled - Wanderlust",
            text: `Hello ${booking.guest.username},\n\nYour booking for "${booking.listing?.title || "your stay"}" has been cancelled.\n\nCancellation Reason: ${cancellationReason}${refundText}\n\nDetails:\nCheck-In: ${new Date(booking.checkIn).toLocaleDateString("en-IN")}\nCheck-Out: ${new Date(booking.checkOut).toLocaleDateString("en-IN")}\n\nIf you have any questions, please contact support.\n\nBest regards,\nThe Wanderlust Team`,
        };

        await emailTransporter.sendMail(mailOptions);
        logger.info(`Booking cancellation email sent to ${maskEmail(booking.guest.email)} for booking ${bookingId}`);
    } catch (err) {
        logger.error(`Failed to send booking cancellation email for booking ${bookingId}: ${err.message}`);
    }
}

// Shared pricing and active-hold filters live in ../utils/bookingHelpers.js.

module.exports.createBooking = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
        throw new ExpressError(404, "Listing Not Found");
    }
    const { checkIn, checkOut, guests, specialRequests } = req.body.booking;
    const requestedGuests = Math.max(1, Number(guests || 1));
    const requestedCheckIn = new Date(checkIn);
    const requestedCheckOut = new Date(checkOut);
    const today = getTodayUtcMidnight();

    if (requestedCheckIn < today) {
        req.flash("error", "Check-in date cannot be in the past.");
        return res.redirect(`/listings/${id}/book`);
    }

    const result = await withListingReservation(id, async ({ listing, session }) => {
        if (!isBookableListing(listing)) throw new ExpressError(404, "Listing Not Found");
        if (listing.owner?.equals(req.user._id)) {
            return { error: "You cannot book your own listing.", redirect: `/listings/${id}` };
        }

        const maxGuests = listing.maxGuests || 4;
        if (requestedGuests > maxGuests) {
            return { error: `This property accommodates up to ${maxGuests} guests.` };
        }
        if (await hasReservationConflict({ listingId: listing._id, checkIn: requestedCheckIn, checkOut: requestedCheckOut, session })) {
            return { error: "This listing is already booked for the selected dates." };
        }

        const { basePrice, taxAmount, totalPrice } = calculateBookingPricing(requestedCheckIn, requestedCheckOut, listing.price);
        if (!Number.isFinite(totalPrice) || totalPrice <= 0) {
            return { error: "This listing cannot be booked with a zero total price." };
        }
        const booking = new Booking({
            listing: id,
            guest: req.user._id,
            checkIn: requestedCheckIn,
            checkOut: requestedCheckOut,
            guests: requestedGuests,
            specialRequests: String(specialRequests || "").trim(),
            basePrice,
            taxAmount,
            totalPrice,
            status: "pending",
            expiresAt: new Date(Date.now() + PENDING_BOOKING_TTL_MS)
        });
        await booking.save({ session });
        return { booking };
    });

    if (result.error) {
        req.flash("error", result.error);
        return res.redirect(result.redirect || `/listings/${id}/book`);
    }

    req.flash("success", "Booking created successfully! Proceeding to payment...");
    res.redirect(`/bookings/${result.booking._id}/checkout`);
};

module.exports.getBookedDates = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id) || !isBookableListing(await Listing.findById(id).select("moderationStatus").lean())) {
        throw new ExpressError(404, "Listing Not Found");
    }
    const reservations = await getReservedDates(id);
    res.json(reservations.map(({ _id, checkIn, checkOut }) => ({ _id, checkIn, checkOut })));
};

// Render dedicated separate booking page with date-wise availability
module.exports.renderBookingPage = async (req, res) => {
    const { id } = req.params;
    const listing = mongoose.isValidObjectId(id)
        ? await Listing.findById(id)
            .populate("owner")
            .populate({ path: "reviews", populate: { path: "author" } })
        : null;
    if (!isBookableListing(listing)) {
        req.flash("error", "Listing you requested for does not exist!");
        return res.redirect("/listings");
    }

    // Remember redirect url so user returns to this booking page if logging in
    if (!req.user) {
        req.session.redirectUrl = req.originalUrl;
    }

    const bookings = await getReservedDates(id);

    // Compute actual review count and average rating directly from database
    let avgRating = "New";
    if (listing.reviews && listing.reviews.length > 0) {
        const sum = listing.reviews.reduce((acc, r) => acc + Number(r.rating || 5), 0);
        avgRating = (sum / listing.reviews.length).toFixed(1);
    }

    res.render("bookings/book.ejs", {
        listing,
        bookings,
        avgRating,
        title: `Book Stay · ${listing.title}`
    });
};

module.exports.myBookings = async (req, res) => {
    const [bookings, sharedPools] = await Promise.all([
        Booking.find({ guest: req.user._id })
            .populate({
                path: "listing",
                select: "title image price location country description category"
            })
            .sort({ createdAt: -1 }),
        RoomSharePool.find({
            participants: {
                $elemMatch: {
                    user: req.user._id,
                    joinStatus: "accepted"
                }
            },
            status: { $in: ["locked", "partially_booked", "confirmed", "cancelled"] }
        })
            .populate("listing", "title image price location country category")
            .populate("initiator", "username")
            .populate("participants.user", "username")
            .sort({ createdAt: -1 })
    ]);
    res.render("bookings/index.ejs", { bookings, sharedPools, title: "My Bookings" });
};

// Edit / Modify existing booking dates (unpaid pending bookings only)
module.exports.editBookingDates = async (req, res) => {
    const { bookingId } = req.params;
    const { checkIn, checkOut, guests } = req.body.booking;
    const before = await Booking.findById(bookingId).select("listing");
    if (!before) throw new ExpressError(404, "Booking Not Found");

    const requestedCheckIn = new Date(checkIn);
    const requestedCheckOut = new Date(checkOut);
    const today = getTodayUtcMidnight();

    if (requestedCheckIn < today || requestedCheckOut <= requestedCheckIn) {
        req.flash("error", requestedCheckIn < today ? "Check-in date cannot be in the past." : "Check-out date must be after check-in date.");
        return res.redirect("/bookings");
    }

    const result = await withListingReservation(before.listing, async ({ listing, session }) => {
        const booking = await Booking.findById(bookingId).session(session);
        if (!booking) throw new ExpressError(404, "Booking Not Found");
        if (!isBookableListing(listing)) return { error: "This listing is unavailable for new dates." };
        if (booking.status !== "pending" || booking.paymentId || booking.razorpayOrderId || booking.isSharedBooking) {
            return { error: "Bookings with checkout started, captured payments or shared stays cannot have dates modified directly." };
        }

        const maxGuests = listing.maxGuests || 4;
        const requestedGuests = guests ? Math.max(1, Number(guests)) : booking.guests;
        if (requestedGuests > maxGuests) {
            return { error: `This property accommodates up to ${maxGuests} guests.` };
        }
        if (await hasReservationConflict({ listingId: listing._id, checkIn: requestedCheckIn, checkOut: requestedCheckOut, bookingId, session })) {
            return { error: "This stay is already booked for these new dates. Please pick different dates." };
        }

        const { basePrice, taxAmount, totalPrice } = calculateBookingPricing(requestedCheckIn, requestedCheckOut, listing.price);
        booking.set({
            checkIn: requestedCheckIn,
            checkOut: requestedCheckOut,
            guests: requestedGuests,
            basePrice,
            taxAmount,
            totalPrice,
            expiresAt: new Date(Date.now() + PENDING_BOOKING_TTL_MS)
        });
        await booking.save({ session });
        return { totalPrice };
    });

    if (result.error) {
        req.flash("error", result.error);
        return res.redirect("/bookings");
    }

    req.flash("success", `Booking dates updated to ${requestedCheckIn.toLocaleDateString("en-IN")} - ${requestedCheckOut.toLocaleDateString("en-IN")} (Total: ₹${result.totalPrice.toLocaleString("en-IN")})!`);
    res.redirect("/bookings");
};

// Cancel booking and request any applicable refund.
module.exports.cancelBooking = async (req, res) => {
    const { bookingId } = req.params;
    const { cancellationReason } = req.body;
    const result = await cancelBooking(bookingId, { actor: req.user._id, reason: cancellationReason });
    if (result.status === "missing") throw new ExpressError(404, "Booking Not Found");
    if (result.status === "forbidden") throw new ExpressError(403, "Not authorized to cancel this booking.");
    if (result.status === "shared") {
        req.flash("error", "Cancel this reservation from the room-share page.");
        return res.redirect(`/room-shares/${result.poolId}`);
    }
    if (result.status === "check_in_passed" || result.alreadyClosed) {
        req.flash("error", result.alreadyClosed ? "This booking is already cancelled." : "You cannot cancel a booking on or after check-in.");
        return res.redirect("/bookings");
    }

    if (result.refundId) {
        await processRefund(razorpayInstance, result.refundId);
    }
    sendBookingCancellationEmail(bookingId, cancellationReason, result.amount).catch((err) => logger.error(err));
    req.flash("success", result.refundId
        ? "Booking cancelled. Check My Bookings for your refund status."
        : "Booking cancelled.");
    res.redirect(result.guest || !result.listingId ? "/bookings" : `/listings/${result.listingId}`);
};

module.exports.confirmBooking = async (req, res) => {
    const booking = await Booking.findById(req.params.bookingId).select("listing status");
    if (!booking) throw new ExpressError(404, "Booking Not Found");
    if (booking.status === "confirmed") {
        req.flash("success", "This booking is already confirmed.");
    } else {
        req.flash("error", "A booking confirms when its payment is captured.");
    }
    res.redirect(`/listings/${booking.listing}`);
};

module.exports.renderCheckout = async (req, res) => {
    const { bookingId } = req.params;
    let booking = await Booking.findById(bookingId).populate("listing").populate("guest");
    if (!booking) throw new ExpressError(404, "Booking Not Found");

    if (!hasActiveHold(booking, ["pending"]) || !isBookableListing(booking.listing)) {
        req.flash("error", "This reservation is no longer available for checkout.");
        return res.redirect("/bookings");
    }

    if (!booking.razorpayOrderId) {
        const amount = Math.round(booking.totalPrice * 100);
        let order;
        try {
            order = await razorpayInstance.orders.create({ amount, currency: "INR", receipt: bookingId });
        } catch {
            throw new ExpressError(502, "Checkout could not create a payment order. Please try again.");
        }

        const updated = await Booking.findOneAndUpdate(
            { _id: bookingId, status: "pending", expiresAt: booking.expiresAt, checkIn: booking.checkIn, checkOut: booking.checkOut, totalPrice: booking.totalPrice, razorpayOrderId: null },
            { $set: { razorpayOrderId: order.id } },
            { returnDocument: "after" }
        ).populate("listing").populate("guest");

        booking = updated || await Booking.findById(bookingId).populate("listing").populate("guest");
        if (!booking?.razorpayOrderId || !hasActiveHold(booking, ["pending"]) || !isBookableListing(booking.listing)) {
            req.flash("error", "The reservation changed. Please review your booking before paying.");
            return res.redirect("/bookings");
        }
    }

    res.render("bookings/checkout.ejs", {
        booking,
        order: { id: booking.razorpayOrderId, amount: Math.round(booking.totalPrice * 100), currency: "INR" },
        razorpayKeyId: process.env.RAZORPAY_KEY_ID,
        title: "Checkout & Payment"
    });
};

module.exports.guestQuickConfirm = async (req, res) => {
    const { bookingId } = req.params;
    const before = await Booking.findById(bookingId).select("listing");
    if (!before) throw new ExpressError(404, "Booking Not Found");

    const confirmed = await withListingReservation(before.listing, async ({ listing, session }) => {
        const booking = await Booking.findOne({ _id: bookingId, guest: req.user._id }).session(session);
        if (!booking || !hasActiveHold(booking, ["pending"]) || !isBookableListing(listing)) return false;
        if (await hasReservationConflict({
            listingId: listing._id, checkIn: booking.checkIn, checkOut: booking.checkOut, bookingId, session
        })) return false;
        booking.set({ status: "confirmed", expiresAt: null });
        await booking.save({ session });
        return true;
    });

    if (confirmed) {
        sendBookingConfirmationEmail(bookingId).catch((err) => logger.error(err));
        req.flash("success", "Booking confirmed! (Payment skipped for the guest evaluation account.)");
    } else {
        req.flash("error", "This demo hold is unavailable for confirmation.");
    }
    res.redirect("/bookings");
};

module.exports.verifyPayment = async (req, res) => {
    const { bookingId } = req.params;
    const { razorpay_payment_id: paymentId, razorpay_order_id: orderId, razorpay_signature: signature } = req.body;
    const booking = await Booking.findOne({ _id: bookingId, guest: req.user._id });
    if (!booking) throw new ExpressError(404, "Booking Not Found");
    if (!booking.razorpayOrderId || booking.razorpayOrderId !== orderId) {
        throw new ExpressError(400, "Order ID mismatch during payment verification.");
    }
    if (typeof paymentId !== "string" || !paymentId || !validSignature(process.env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`, signature)) {
        throw new ExpressError(400, "Payment signature verification failed.");
    }
    if (booking.paymentId === paymentId) return res.redirect("/bookings");

    let payment;
    try {
        payment = await razorpayInstance.payments.fetch(paymentId);
    } catch {
        throw new ExpressError(502, "Could not verify the payment with Razorpay. Check your booking before paying again.");
    }
    if (payment?.id !== paymentId || payment.order_id !== orderId) {
        throw new ExpressError(400, "Payment details do not match the checkout order.");
    }

    const result = await finalizeBookingPayment(bookingId, payment);
    if (result.status === "confirmed") {
        sendBookingConfirmationEmail(result.bookingId).catch((err) => logger.error(err));
        req.flash("success", "Payment captured and booking confirmed.");
    } else if (result.status === "reconciliation") {
        req.flash("error", "Payment was captured but the booking could not be confirmed. Contact support before paying again.");
    } else if (result.status !== "already_recorded") {
        req.flash("error", "Payment capture is pending. Check your booking before paying again.");
    }
    res.redirect("/bookings");
};

// Clear all demo bookings for the guest evaluation account
module.exports.clearGuestBookings = async (req, res) => {
    if (req.user && req.user.username === "guest_user") {
        const result = await Booking.deleteMany({ guest: req.user._id, paymentId: null, razorpayOrderId: null, isSharedBooking: { $ne: true } });
        logger.info(`Cleared ${result.deletedCount} demo bookings for guest_user`);
        req.flash("success", "Unpaid demo bookings without a payment order have been cleared.");
    }
    res.redirect("/bookings");
};

// Clear ALL bookings from the database
module.exports.clearAllBookings = async (req, res) => {
    try {
        const result = await Booking.deleteMany({});
        logger.info(`Cleared all bookings (${result.deletedCount} booking(s) deleted)`);
        req.flash("success", `All booking data has been cleared (${result.deletedCount} record(s) removed).`);
    } catch (err) {
        logger.error("Failed to clear bookings: " + err.message);
        req.flash("error", "Unable to clear booking data. Please try again.");
    }
    return res.redirect("/bookings");
};

module.exports.renderReceipt = async (req, res) => {
    const { bookingId } = req.params;
    const booking = await Booking.findById(bookingId)
        .populate({
            path: "listing",
            populate: { path: "owner", select: "username" }
        })
        .populate("guest", "username email");
    if (!booking) {
        throw new ExpressError(404, "Booking Not Found");
    }
    res.render("bookings/receipt.ejs", {
        booking,
        title: `Booking Receipt · ${booking._id.toString().slice(-6).toUpperCase()}`
    });
};

module.exports.razorpayWebhook = async (req, res) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return res.status(503).json({ error: "Razorpay webhook secret not configured" });

    if (!Buffer.isBuffer(req.rawBody) || !validSignature(secret, req.rawBody, req.headers["x-razorpay-signature"])) {
        logger.warn("Invalid Razorpay webhook signature received.");
        return res.status(400).json({ error: "Invalid webhook signature" });
    }

    const payment = req.body?.payload?.payment?.entity;
    if (["payment.captured", "order.paid"].includes(req.body?.event) && isCapturedPayment(payment)) {
        const booking = await Booking.findOne({ razorpayOrderId: payment.order_id, isSharedBooking: { $ne: true } }).select("_id");
        if (booking) {
            const result = await finalizeBookingPayment(booking._id, payment);
            if (result.status === "confirmed") {
                sendBookingConfirmationEmail(result.bookingId).catch((err) => logger.error(err));
            }
        } else {
            const pool = await RoomSharePool.findOne({ "participants.razorpayOrderId": payment.order_id }).select("_id");
            if (pool) await finalizeRoomSharePayment(pool._id, payment);
        }
    }

    res.status(200).json({ status: "ok" });
};
