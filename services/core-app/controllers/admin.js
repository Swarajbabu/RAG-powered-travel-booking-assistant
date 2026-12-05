const mongoose = require("mongoose");
const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const Review = require("../models/review");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const Itinerary = require("../models/itinerary");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const AuditLog = require("../models/auditLog");
const { cloudinary } = require("../cloudconfig.js");
const logger = require("../config/logger");
const RefundRequest = require("../models/refundRequest");
const { cancelBooking } = require("../services/bookingCancellation");
const { cancelRoomShare } = require("../services/roomShareCancellation");
const { removeUnreservedListing } = require("../services/reservations");
const { getSafeRedirectPath } = require("../utils/safeRedirect");

const PAGE_LIMIT = 15;

function escapeRegex(str) {
    return String(str || "").replace(/[/\-\\^$*+?.()|[\]{}]/g, "\\$&");
}

function parsePage(rawPage) {
    const num = parseInt(rawPage, 10);
    return Number.isFinite(num) && num >= 1 ? num : 1;
}

function ensureValidId(id, req, res, redirectTo) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
        req.flash("error", "Invalid record identifier.");
        res.redirect(redirectTo);
        return false;
    }
    return true;
}

async function recordAudit(req, action, targetModel, targetId, reason = "", metadata = {}) {
    try {
        await AuditLog.create({
            admin: req.user._id,
            action,
            targetModel,
            targetId: targetId || null,
            reason: String(reason || "").trim().slice(0, 400),
            metadata
        });
    } catch (err) {
        logger.error(`Failed to write AuditLog (${action}): ${err.message}`);
    }
}

async function checkMicroserviceHealth(url) {
    if (!url || process.env.NODE_ENV === "test") {
        return { configured: Boolean(url), status: process.env.NODE_ENV === "test" ? "skipped_in_test" : "unconfigured" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
        const cleanBase = url.replace(/\/+$/, "");
        const response = await fetch(`${cleanBase}/health`, { signal: controller.signal });
        return { configured: true, status: response.ok ? "healthy" : `http_${response.status}` };
    } catch (err) {
        return { configured: true, status: "unreachable" };
    } finally {
        clearTimeout(timer);
    }
}

module.exports.renderDashboard = async (req, res) => {
    const [
        totalUsers,
        verifiedUsers,
        suspendedUsers,
        hostCount,
        adminCount,
        totalListings,
        pendingListings,
        pausedListings,
        featuredListings,
        totalBookings,
        confirmedBookingsCount,
        pendingBookingsCount,
        cancelledBookingsCount,
        pendingRefundsCount,
        revenueAgg,
        totalReviews,
        openRoomShares,
        openCarPools,
        totalItineraries,
        failedItineraryJobs,
        recentBookings,
        recentListings,
        recentUsers,
        recentAuditLogs,
        ragHealth,
        plannerHealth
    ] = await Promise.all([
        User.countDocuments({}),
        User.countDocuments({ emailVerified: true }),
        User.countDocuments({ status: { $in: ["suspended", "banned"] } }),
        User.countDocuments({ role: "host" }),
        User.countDocuments({ role: "admin" }),
        Listing.countDocuments({}),
        Listing.countDocuments({ moderationStatus: "pending" }),
        Listing.countDocuments({ moderationStatus: { $in: ["paused", "rejected"] } }),
        Listing.countDocuments({ isFeatured: true }),
        Booking.countDocuments({}),
        Booking.countDocuments({ status: "confirmed" }),
        Booking.countDocuments({ status: "pending" }),
        Booking.countDocuments({ status: "cancelled" }),
        Booking.countDocuments({ refundStatus: "pending" }),
        Booking.aggregate([
            { $match: { status: "confirmed" } },
            { $group: { _id: null, total: { $sum: "$totalPrice" } } }
        ]),
        Review.countDocuments({}),
        RoomSharePool.countDocuments({ status: "open" }),
        CarPool.countDocuments({ status: "open" }),
        Itinerary.countDocuments({}),
        ItineraryGenerationJob.countDocuments({ status: "failed" }),
        Booking.find({})
            .populate("listing", "title location country")
            .populate("guest", "username email")
            .sort({ createdAt: -1 })
            .limit(6),
        Listing.find({})
            .populate("owner", "username email")
            .sort({ _id: -1 })
            .limit(6),
        User.find({})
            .select("username email role status emailVerified createdAt lastLoginAt")
            .sort({ _id: -1 })
            .limit(6),
        AuditLog.find({})
            .populate("admin", "username")
            .sort({ createdAt: -1 })
            .limit(8),
        checkMicroserviceHealth(process.env.RAG_SERVICE_URL),
        checkMicroserviceHealth(process.env.PLANNER_SERVICE_URL)
    ]);

    const grossRevenue = revenueAgg && revenueAgg[0] ? Number(revenueAgg[0].total || 0) : 0;

    res.render("admin/dashboard.ejs", {
        stats: {
            totalUsers,
            verifiedUsers,
            suspendedUsers,
            hostCount,
            adminCount,
            totalListings,
            pendingListings,
            pausedListings,
            featuredListings,
            totalBookings,
            confirmedBookingsCount,
            pendingBookingsCount,
            cancelledBookingsCount,
            pendingRefundsCount,
            grossRevenue,
            totalReviews,
            openRoomShares,
            openCarPools,
            totalItineraries,
            failedItineraryJobs
        },
        recentBookings,
        recentListings,
        recentUsers,
        recentAuditLogs,
        servicesHealth: {
            core: { configured: true, status: "healthy" },
            rag: ragHealth,
            planner: plannerHealth
        },
        activeSection: "overview",
        title: "Admin Console"
    });
};

module.exports.renderUsers = async (req, res) => {
    const q = String(req.query.q || "").trim();
    const role = String(req.query.role || "").trim();
    const status = String(req.query.status || "").trim();
    const page = parsePage(req.query.page);

    const filter = {};
    if (q) {
        const rx = new RegExp(escapeRegex(q), "i");
        filter.$or = [{ username: rx }, { email: rx }];
    }
    if (["user", "host", "admin"].includes(role)) filter.role = role;
    if (["active", "suspended", "banned"].includes(status)) filter.status = status;

    const [totalCount, users] = await Promise.all([
        User.countDocuments(filter),
        User.find(filter)
            .select("username email role status suspensionReason emailVerified authProvider lastLoginAt")
            .sort({ _id: -1 })
            .skip((page - 1) * PAGE_LIMIT)
            .limit(PAGE_LIMIT)
    ]);

    res.render("admin/users.ejs", {
        users,
        totalCount,
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(totalCount / PAGE_LIMIT)),
        filters: { q, role, status },
        activeSection: "users",
        title: "Manage Users · Admin"
    });
};

module.exports.updateUserRole = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/users")) return;

    const { role, reason } = req.body;
    const targetUser = await User.findById(id);
    if (!targetUser) {
        req.flash("error", "User not found.");
        return res.redirect("/admin/users");
    }

    if (targetUser._id.equals(req.user._id) && role !== "admin") {
        req.flash("error", "You cannot remove your own admin role while signed into the console.");
        return res.redirect("/admin/users");
    }

    const previousRole = targetUser.role;
    targetUser.role = role;
    await targetUser.save();

    await recordAudit(req, "user.role_updated", "User", targetUser._id, reason, {
        username: targetUser.username,
        previousRole,
        nextRole: role
    });

    req.flash("success", `Updated ${targetUser.username}'s role to ${role}.`);
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/users"));
};

module.exports.updateUserStatus = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/users")) return;

    const { status, reason } = req.body;
    const targetUser = await User.findById(id);
    if (!targetUser) {
        req.flash("error", "User not found.");
        return res.redirect("/admin/users");
    }

    if (targetUser._id.equals(req.user._id) && status !== "active") {
        req.flash("error", "You cannot suspend or ban your own admin account.");
        return res.redirect("/admin/users");
    }

    const previousStatus = targetUser.status || "active";
    targetUser.status = status;
    targetUser.suspensionReason = status === "active" ? "" : String(reason || "").trim();
    await targetUser.save();

    await recordAudit(req, "user.status_updated", "User", targetUser._id, reason, {
        username: targetUser.username,
        previousStatus,
        nextStatus: status
    });

    req.flash("success", `Account status for ${targetUser.username} set to ${status}.`);
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/users"));
};

module.exports.verifyUserEmail = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/users")) return;

    const targetUser = await User.findById(id);
    if (!targetUser) {
        req.flash("error", "User not found.");
        return res.redirect("/admin/users");
    }

    targetUser.emailVerified = true;
    targetUser.otpHash = undefined;
    targetUser.otpExpiresAt = undefined;
    await targetUser.save();

    await recordAudit(req, "user.email_verified", "User", targetUser._id, "Manual admin verification", {
        username: targetUser.username,
        email: targetUser.email
    });

    req.flash("success", `Verified email for ${targetUser.username}.`);
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/users"));
};

module.exports.renderListings = async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 100);
    const moderation = String(req.query.moderation || "").trim();
    const featured = String(req.query.featured || "").trim();
    const page = parsePage(req.query.page);

    const filter = {};
    if (q) {
        const rx = new RegExp(escapeRegex(q), "i");
        filter.$or = [{ title: rx }, { location: rx }, { country: rx }];
    }
    if (["approved", "pending", "paused", "rejected"].includes(moderation)) {
        if (moderation === "approved") {
            filter.moderationStatus = { $in: ["approved", null] };
        } else {
            filter.moderationStatus = moderation;
        }
    }
    if (featured === "true") filter.isFeatured = true;

    const [totalCount, listings] = await Promise.all([
        Listing.countDocuments(filter),
        Listing.find(filter)
            .populate("owner", "username email")
            .sort({ _id: -1 })
            .skip((page - 1) * PAGE_LIMIT)
            .limit(PAGE_LIMIT)
    ]);

    res.render("admin/listings.ejs", {
        listings,
        totalCount,
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(totalCount / PAGE_LIMIT)),
        filters: { q, moderation, featured },
        activeSection: "listings",
        title: "Moderate Stays · Admin"
    });
};

module.exports.updateListingModeration = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/listings")) return;

    const { moderationStatus, moderationNote } = req.body;
    const listing = await Listing.findById(id);
    if (!listing) {
        req.flash("error", "Listing not found.");
        return res.redirect("/admin/listings");
    }

    const previousStatus = listing.moderationStatus || "approved";
    listing.moderationStatus = moderationStatus;
    listing.moderationNote = String(moderationNote || "").trim();
    await listing.save();

    await recordAudit(req, "listing.moderation_updated", "Listing", listing._id, moderationNote, {
        title: listing.title,
        previousStatus,
        nextStatus: moderationStatus
    });

    req.flash("success", `"${listing.title}" marked as ${moderationStatus}.`);
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/listings"));
};

module.exports.toggleListingFeatured = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/listings")) return;

    const listing = await Listing.findById(id);
    if (!listing) {
        req.flash("error", "Listing not found.");
        return res.redirect("/admin/listings");
    }

    listing.isFeatured = !listing.isFeatured;
    await listing.save();

    await recordAudit(req, listing.isFeatured ? "listing.featured" : "listing.unfeatured", "Listing", listing._id, "", {
        title: listing.title,
        isFeatured: listing.isFeatured
    });

    req.flash("success", `"${listing.title}" ${listing.isFeatured ? "featured" : "removed from featured"}.`);
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/listings"));
};

module.exports.deleteListing = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/listings")) return;

    let deleted;
    try {
        deleted = await removeUnreservedListing(id);
    } catch (err) {
        if (err.statusCode !== 409) throw err;
        req.flash("error", err.message);
        return res.redirect("/admin/listings");
    }
    if (!deleted) {
        req.flash("error", "Listing not found.");
        return res.redirect("/admin/listings");
    }

    if (process.env.NODE_ENV !== "test") {
        const imgs = Array.isArray(deleted.images) && deleted.images.length > 0
            ? deleted.images
            : (deleted.image && deleted.image.filename ? [deleted.image] : []);
        for (const img of imgs) {
            if (img && img.filename && img.filename !== "test_image" && img.filename !== "listingimage") {
                try {
                    await cloudinary.uploader.destroy(img.filename);
                } catch (err) {
                    logger.error(`Admin delete Cloudinary cleanup error: ${err.message}`);
                }
            }
        }
    }

    await recordAudit(req, "listing.deleted", "Listing", deleted._id, req.body?.reason || "", {
        title: deleted.title,
        location: deleted.location
    });

    req.flash("success", `Deleted stay "${deleted.title}".`);
    return res.redirect("/admin/listings");
};

module.exports.renderBookings = async (req, res) => {
    const q = String(req.query.q || "").trim();
    const status = String(req.query.status || "").trim();
    const refundStatus = String(req.query.refundStatus || "").trim();
    const page = parsePage(req.query.page);

    const filter = {};
    if (["pending", "confirmed", "cancelled"].includes(status)) filter.status = status;
    if (["not_applicable", "pending", "processed", "failed"].includes(refundStatus)) filter.refundStatus = refundStatus;
    if (q) {
        if (mongoose.Types.ObjectId.isValid(q)) {
            filter._id = q;
        } else {
            const rx = new RegExp(escapeRegex(q), "i");
            const [matchingUsers, matchingListings] = await Promise.all([
                User.find({ $or: [{ username: rx }, { email: rx }] }).distinct("_id"),
                Listing.find({ $or: [{ title: rx }, { location: rx }] }).distinct("_id")
            ]);
            filter.$or = [
                { guest: { $in: matchingUsers } },
                { listing: { $in: matchingListings } },
                { paymentId: rx }
            ];
        }
    }

    const [totalCount, bookings] = await Promise.all([
        Booking.countDocuments(filter),
        Booking.find(filter)
            .populate("listing", "title location country price")
            .populate("guest", "username email")
            .sort({ createdAt: -1 })
            .skip((page - 1) * PAGE_LIMIT)
            .limit(PAGE_LIMIT)
    ]);

    res.render("admin/bookings.ejs", {
        bookings,
        totalCount,
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(totalCount / PAGE_LIMIT)),
        filters: { q, status, refundStatus },
        activeSection: "bookings",
        title: "Bookings & Refunds · Admin"
    });
};

module.exports.updateBookingStatus = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/bookings")) return;

    const { status, cancellationReason } = req.body;
    if (status !== "cancelled") {
        req.flash("error", "Pending and confirmed states are set by the reservation and payment flow.");
        return res.redirect("/admin/bookings");
    }
    const reason = String(cancellationReason || "Cancelled by platform administrator").trim();
    const result = await cancelBooking(id, { actor: req.user._id, reason, administrator: true });
    if (result.status === "shared") {
        req.flash("error", "Close this booking through its room-share pool.");
        return res.redirect("/admin/community");
    }
    if (result.status !== "cancelled" || result.alreadyClosed) {
        req.flash("error", result.alreadyClosed ? "Booking is already cancelled." : "Booking not found.");
        return res.redirect("/admin/bookings");
    }

    await recordAudit(req, "booking.status_updated", "Booking", id, reason, {
        previousStatus: result.previousStatus, nextStatus: status, refundStatus: result.refundId ? "pending" : "not_applicable"
    });
    req.flash("success", result.refundId ? "Booking cancelled and refund queued." : "Booking cancelled.");
    return res.redirect("/admin/bookings");
};

module.exports.updateBookingRefund = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/bookings")) return;

    const { refundStatus, refundId, reason } = req.body;
    const result = await mongoose.connection.transaction(async (session) => {
        const booking = await Booking.findById(id).session(session);
        if (!booking || booking.status !== "cancelled" || booking.isSharedBooking) {
            return { error: "Refunds can only be recorded against cancelled individual bookings." };
        }
        if (refundStatus === "processed" && !refundId && !booking.refundId) {
            return { error: "An issued refund requires its provider reference." };
        }
        const payment = booking.paymentId ? await RefundRequest.findById(booking.paymentId).session(session) : null;
        if (payment?.leaseUntil && payment.leaseUntil > new Date()) {
            return { error: "A refund attempt is in progress. Please check again shortly." };
        }

        const previousRefundStatus = booking.refundStatus;
        booking.refundStatus = refundStatus;
        if (refundId) booking.refundId = String(refundId).trim();
        await booking.save({ session });
        if (payment && refundStatus !== "not_applicable") {
            payment.set({ status: refundStatus, providerRefundId: booking.refundId });
            await payment.save({ session });
        }
        return { previousRefundStatus, refundId: booking.refundId };
    });

    if (result.error) {
        req.flash("error", result.error);
        return res.redirect("/admin/bookings");
    }
    await recordAudit(req, "booking.refund_updated", "Booking", id, reason, {
        previousRefundStatus: result.previousRefundStatus,
        nextRefundStatus: refundStatus,
        refundId: result.refundId || null
    });
    req.flash("success", `Refund state updated to ${refundStatus}.`);
    return res.redirect("/admin/bookings");
};

module.exports.renderReviews = async (req, res) => {
    const q = String(req.query.q || "").trim();
    const rating = parseInt(req.query.rating, 10);
    const page = parsePage(req.query.page);

    const filter = {};
    if (q) filter.comment = new RegExp(escapeRegex(q), "i");
    if (Number.isFinite(rating) && rating >= 1 && rating <= 5) filter.rating = rating;

    const [totalCount, reviews] = await Promise.all([
        Review.countDocuments(filter),
        Review.find(filter)
            .populate("author", "username email")
            .sort({ createdAt: -1 })
            .skip((page - 1) * PAGE_LIMIT)
            .limit(PAGE_LIMIT)
    ]);

    const reviewIds = reviews.map((r) => r._id);
    const parentListings = reviewIds.length > 0
        ? await Listing.find({ reviews: { $in: reviewIds } }).select("title location reviews")
        : [];

    const listingByReviewId = new Map();
    for (const lst of parentListings) {
        for (const rId of lst.reviews || []) {
            listingByReviewId.set(rId.toString(), lst);
        }
    }

    const enrichedReviews = reviews.map((rev) => ({
        review: rev,
        listing: listingByReviewId.get(rev._id.toString()) || null
    }));

    res.render("admin/reviews.ejs", {
        enrichedReviews,
        totalCount,
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(totalCount / PAGE_LIMIT)),
        filters: { q, rating: Number.isFinite(rating) ? String(rating) : "" },
        activeSection: "reviews",
        title: "Review Moderation · Admin"
    });
};

module.exports.deleteReview = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/reviews")) return;

    const deleted = await Review.findByIdAndDelete(id);
    if (!deleted) {
        req.flash("error", "Review not found.");
        return res.redirect("/admin/reviews");
    }

    await Listing.updateMany({ reviews: id }, { $pull: { reviews: id } });

    await recordAudit(req, "review.deleted", "Review", deleted._id, req.body?.reason || "", {
        rating: deleted.rating,
        commentSnippet: String(deleted.comment || "").slice(0, 120)
    });

    req.flash("success", "Review removed from listing.");
    return res.redirect(getSafeRedirectPath(req.get("Referrer"), "/admin/reviews"));
};

module.exports.renderCommunity = async (req, res) => {
    const [roomShares, carPools, itineraryJobs] = await Promise.all([
        RoomSharePool.find({})
            .populate("initiator", "username email")
            .populate("listing", "title location")
            .sort({ createdAt: -1 })
            .limit(30),
        CarPool.find({})
            .populate("driver", "username email")
            .sort({ createdAt: -1 })
            .limit(30),
        ItineraryGenerationJob.find({})
            .populate("user", "username email")
            .sort({ createdAt: -1 })
            .limit(20)
    ]);

    res.render("admin/community.ejs", {
        roomShares,
        carPools,
        itineraryJobs,
        activeSection: "community",
        title: "Community & AI Jobs · Admin"
    });
};

module.exports.closeRoomShare = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/community")) return;

    const reason = req.body?.reason || "Closed by platform administrator";
    const result = await cancelRoomShare(id, { actorId: req.user._id, reason, administrator: true });
    if (result.status !== "cancelled" || result.alreadyClosed) {
        req.flash("error", result.alreadyClosed ? "Room-share pool is already closed." : "Room-share pool not found.");
        return res.redirect("/admin/community");
    }

    await recordAudit(req, "room_share.closed", "RoomSharePool", id, reason, {
        previousStatus: result.previousStatus, refundsQueued: result.refundIds.length
    });
    req.flash("success", result.refundIds.length ? "Room-share pool closed and refunds queued." : "Room-share pool closed.");
    return res.redirect("/admin/community");
};

module.exports.closeCarPool = async (req, res) => {
    const { id } = req.params;
    if (!ensureValidId(id, req, res, "/admin/community")) return;

    const ride = await CarPool.findById(id);
    if (!ride) {
        req.flash("error", "Car-pool listing not found.");
        return res.redirect("/admin/community");
    }

    ride.status = "cancelled";
    await ride.save();

    await recordAudit(req, "car_pool.closed", "CarPool", ride._id, req.body?.reason || "", {
        origin: ride.origin,
        destination: ride.destination
    });

    req.flash("success", "Car-pool ride cancelled.");
    return res.redirect("/admin/community");
};

module.exports.renderAuditLogs = async (req, res) => {
    const targetModel = String(req.query.targetModel || "").trim();
    const page = parsePage(req.query.page);

    const filter = {};
    if (["User", "Listing", "Booking", "Review", "RoomSharePool", "CarPool", "Itinerary", "System"].includes(targetModel)) {
        filter.targetModel = targetModel;
    }

    const [totalCount, logs] = await Promise.all([
        AuditLog.countDocuments(filter),
        AuditLog.find(filter)
            .populate("admin", "username email")
            .sort({ createdAt: -1 })
            .skip((page - 1) * 25)
            .limit(25)
    ]);

    res.render("admin/auditLogs.ejs", {
        logs,
        totalCount,
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(totalCount / 25)),
        filters: { targetModel },
        activeSection: "audit",
        title: "Audit Log · Admin"
    });
};
