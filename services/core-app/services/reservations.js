const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const ExpressError = require("../utils/ExpressError");
const { activeBookingFilter } = require("../utils/bookingHelpers");

function activePoolFilter(extra = {}) {
    return {
        ...extra,
        $or: [
            { status: "confirmed" },
            { status: { $in: ["locked", "partially_booked"] }, expiresAt: null },
            { status: { $in: ["locked", "partially_booked"] }, expiresAt: { $gt: new Date() } }
        ]
    };
}

function isBookableListing(listing) {
    return Boolean(listing && !["pending", "paused", "rejected"].includes(listing.moderationStatus));
}

function withListingReservation(listingId, work, { allowMissing = false } = {}) {
    return mongoose.connection.transaction(async (session) => {
        // Updating the same listing serializes interval decisions across requests and app instances.
        const listing = await Listing.findByIdAndUpdate(
            listingId,
            { $inc: { reservationRevision: 1 } },
            { session, returnDocument: "after" }
        );
        if (!listing && !allowMissing) throw new ExpressError(404, "Listing Not Found");
        return work({ listing, session });
    });
}

async function hasReservationConflict({ listingId, checkIn, checkOut, bookingId, poolId, session }) {
    const dates = { listing: listingId, checkIn: { $lt: checkOut }, checkOut: { $gt: checkIn } };
    const bookingFilter = activeBookingFilter(dates);
    const poolFilter = activePoolFilter(dates);
    if (bookingId) bookingFilter._id = { $ne: bookingId };
    if (poolId) {
        poolFilter._id = { $ne: poolId };
        bookingFilter.roomSharePool = { $ne: poolId };
    }

    if (await Booking.exists(bookingFilter).session(session)) return true;
    return Boolean(await RoomSharePool.exists(poolFilter).session(session));
}

async function getReservedDates(listingId, { checkIn, checkOut, upcoming = false, limit = 0 } = {}) {
    const dates = { listing: listingId };
    if (checkIn && checkOut) {
        dates.checkIn = { $lt: checkOut };
        dates.checkOut = { $gt: checkIn };
    } else if (upcoming) {
        dates.checkOut = { $gte: new Date() };
    }

    const [bookings, pools] = await Promise.all([
        Booking.find(activeBookingFilter(dates)).select("checkIn checkOut status").sort({ checkIn: 1 }).limit(limit).lean(),
        RoomSharePool.find(activePoolFilter({
            ...dates,
            status: { $in: ["locked", "partially_booked"] }
        })).select("checkIn checkOut").sort({ checkIn: 1 }).limit(limit).lean()
    ]);
    const ranges = [...bookings, ...pools.map((pool) => ({ ...pool, status: "pending" }))]
        .sort((a, b) => a.checkIn - b.checkIn);
    return limit > 0 ? ranges.slice(0, limit) : ranges;
}

async function findUnavailableListingIds(checkIn, checkOut) {
    const dates = { checkIn: { $lt: checkOut }, checkOut: { $gt: checkIn } };
    const [bookings, pools] = await Promise.all([
        Booking.distinct("listing", activeBookingFilter(dates)),
        RoomSharePool.distinct("listing", activePoolFilter({ ...dates, listing: { $ne: null } }))
    ]);
    return [...bookings, ...pools];
}

async function removeUnreservedListing(listingId) {
    return withListingReservation(listingId, async ({ listing, session }) => {
        if (!listing) return null;
        const dates = { listing: listingId, checkOut: { $gt: new Date() } };
        if (await Booking.exists(activeBookingFilter(dates)).session(session)
            || await RoomSharePool.exists(activePoolFilter(dates)).session(session)) {
            throw new ExpressError(409, "Cancel active or upcoming reservations before deleting this listing.");
        }
        return Listing.findByIdAndDelete(listingId, { session });
    }, { allowMissing: true });
}

module.exports = {
    activePoolFilter,
    removeUnreservedListing,
    getReservedDates,
    findUnavailableListingIds,
    hasReservationConflict,
    isBookableListing,
    withListingReservation
};

