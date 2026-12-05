const mongoose = require("mongoose");
const Listing = require("./models/listing");
const Review = require("./models/review");
const Booking = require("./models/booking");
const RoomSharePool = require("./models/roomShare");
const { cloudinary } = require("./cloudconfig.js");
const { getSafeRedirectPath } = require("./utils/safeRedirect.js");
const {
    ListingSchema,
    reviewSchema,
    bookingSchema,
    editBookingDatesSchema,
    cancelBookingSchema,
    roomShareSchema,
    roomShareJoinSchema,
    roomShareSelectStaySchema,
    carPoolSchema,
    carPoolJoinSchema,
    carPoolStatusSchema,
    carPoolMessageSchema,
    carPoolContactSchema,
    itineraryRequestSchema,
    itineraryStopSwapSchema,
    adminUserRoleSchema,
    adminUserStatusSchema,
    adminListingModerationSchema,
    adminBookingStatusSchema,
    adminBookingRefundSchema,
    adminReasonSchema
} = require("./schema.js");
const ExpressError = require("./utils/ExpressError.js");

const DEMO_PRIVILEGED_USERNAMES = new Set(["wanderlust_admin", "Wonderlust_host"]);

function wantsJsonResponse(req) {
    return Boolean(
        req.xhr
        || (req.originalUrl && req.originalUrl.startsWith("/api/"))
        || (req.headers.accept && req.headers.accept.includes("application/json") && !req.accepts("html"))
        || (req.headers["content-type"] && req.headers["content-type"].includes("application/json") && !req.accepts("html"))
    );
}

// Centralized privilege check: real admins always pass; demo usernames only bypass ownership when ENABLE_DEMO_MODE=true.
function hasAdminOrDemoPrivilege(user) {
    if (!user) return false;
    if (user.role === "admin") return true;
    return process.env.NODE_ENV !== "production"
        && process.env.ENABLE_DEMO_MODE === "true"
        && DEMO_PRIVILEGED_USERNAMES.has(user.username);
}

module.exports.hasAdminOrDemoPrivilege = hasAdminOrDemoPrivilege;
module.exports.wantsJsonResponse = wantsJsonResponse;

async function cleanupUploadedFiles(files) {
    if (!Array.isArray(files) || files.length === 0) return;
    await Promise.allSettled(
        files
            .map((file) => file && file.filename)
            .filter(Boolean)
            .map((filename) => cloudinary.uploader.destroy(filename))
    );
}

function createJoiValidator(schema, { redirectFallback = null } = {}) {
    return async (req, res, next) => {
        const bodyCopy = { ...req.body };
        delete bodyCopy._csrf;
        delete bodyCopy._method;
        const { error, value } = schema.validate(bodyCopy);
        if (error) {
            await cleanupUploadedFiles(req.files);
            const errMsg = error.details.map((el) => el.message).join(",");
            if (redirectFallback) {
                req.flash("error", errMsg);
                return res.redirect(getSafeRedirectPath(req.get("Referrer"), redirectFallback));
            }
            return next(new ExpressError(400, errMsg));
        }
        if (value && typeof value === "object") {
            if (req.body && req.body._csrf) value._csrf = req.body._csrf;
            if (req.body && req.body._method) value._method = req.body._method;
            req.body = value;
        }
        return next();
    };
}

// Middleware to check if the user is currently logged in.
module.exports.isLoggedIn = (req, res, next) => {
    if (!req.isAuthenticated()) {
        if (wantsJsonResponse(req)) {
            return res.status(401).json({ error: "Authentication required" });
        }
        req.session.redirectUrl = getSafeRedirectPath(req.originalUrl, "/listings");
        req.flash("error", "You must be logged in to continue!");
        return res.redirect("/login");
    }
    next();
};

// Middleware to verify the logged-in user has confirmed their email address via OTP or OAuth.
module.exports.isEmailVerified = (req, res, next) => {
    if (req.user && !req.user.emailVerified) {
        req.flash("error", "Please verify your email address to proceed. Check your inbox for the OTP code.");
        req.session.otpEmail = req.user.email;
        return res.redirect("/login/otp/verify");
    }
    next();
};

// Middleware to save the page URL the user was trying to access before being redirected to login.
module.exports.saveRedirectUrl = (req, res, next) => {
    if (req.session && req.session.redirectUrl) {
        res.locals.redirectUrl = getSafeRedirectPath(req.session.redirectUrl, "/listings");
    }
    next();
};

// Middleware to authorize edit/delete actions by verifying if the logged-in user is the owner of the listing.
module.exports.isOwner = async (req, res, next) => {
    try {
        const { id } = req.params;
        if (!mongoose.isValidObjectId(id)) {
            req.flash("error", "Listing you requested for does not exist!");
            return res.redirect("/listings");
        }
        const listing = await Listing.findById(id);
        if (!listing) {
            req.flash("error", "Listing you requested for does not exist!");
            return res.redirect("/listings");
        }
        const isAllowed = Boolean(
            res.locals.currUser &&
            (listing.owner.equals(res.locals.currUser._id) || hasAdminOrDemoPrivilege(res.locals.currUser))
        );
        if (!isAllowed) {
            req.flash("error", "You are not the owner of this listing");
            return res.redirect(`/listings/${id}`);
        }
        return next();
    } catch (err) {
        return next(err);
    }
};

// Joi body validators
module.exports.validateListing = createJoiValidator(ListingSchema);
module.exports.validateReview = createJoiValidator(reviewSchema);
module.exports.validateBooking = createJoiValidator(bookingSchema);
module.exports.validateEditBookingDates = createJoiValidator(editBookingDatesSchema, { redirectFallback: "/bookings" });
module.exports.validateCancellation = createJoiValidator(cancelBookingSchema, { redirectFallback: "/bookings" });
module.exports.validateRoomShare = createJoiValidator(roomShareSchema, { redirectFallback: "/room-shares" });
module.exports.validateRoomShareJoin = createJoiValidator(roomShareJoinSchema, { redirectFallback: "/room-shares" });
module.exports.validateRoomShareSelectStay = createJoiValidator(roomShareSelectStaySchema, { redirectFallback: "/room-shares" });
module.exports.validateCarPool = createJoiValidator(carPoolSchema, { redirectFallback: "/car-pools/new" });
module.exports.validateCarPoolJoin = createJoiValidator(carPoolJoinSchema, { redirectFallback: "/car-pools" });
module.exports.validateCarPoolStatus = createJoiValidator(carPoolStatusSchema, { redirectFallback: "/car-pools" });
module.exports.validateCarPoolMessage = createJoiValidator(carPoolMessageSchema, { redirectFallback: "/car-pools" });
module.exports.validateCarPoolContact = createJoiValidator(carPoolContactSchema, { redirectFallback: "/car-pools" });
module.exports.validateItineraryRequest = createJoiValidator(itineraryRequestSchema, { redirectFallback: "/itineraries/new" });
module.exports.validateItineraryStopSwap = createJoiValidator(itineraryStopSwapSchema);
module.exports.validateAdminUserRole = createJoiValidator(adminUserRoleSchema, { redirectFallback: "/admin/users" });
module.exports.validateAdminUserStatus = createJoiValidator(adminUserStatusSchema, { redirectFallback: "/admin/users" });
module.exports.validateAdminListingModeration = createJoiValidator(adminListingModerationSchema, { redirectFallback: "/admin/listings" });
module.exports.validateAdminBookingStatus = createJoiValidator(adminBookingStatusSchema, { redirectFallback: "/admin/bookings" });
module.exports.validateAdminBookingRefund = createJoiValidator(adminBookingRefundSchema, { redirectFallback: "/admin/bookings" });
module.exports.validateAdminReason = createJoiValidator(adminReasonSchema, { redirectFallback: "/admin" });

// Strict administrator guard: only real users with role === "admin" are permitted (never demo guest accounts).
module.exports.isAdmin = (req, res, next) => {
    if (!req.isAuthenticated || !req.isAuthenticated()) {
        if (req.xhr || (req.headers.accept && req.headers.accept.includes("application/json") && !req.accepts("html"))) {
            return res.status(401).json({ error: "Authentication required" });
        }
        req.session.redirectUrl = req.originalUrl;
        req.flash("error", "You must log in with an administrator account to continue.");
        return res.redirect("/login");
    }
    if (!req.user || req.user.role !== "admin") {
        if (req.xhr || (req.headers.accept && req.headers.accept.includes("application/json") && !req.accepts("html"))) {
            return res.status(403).json({ error: "Administrator access required" });
        }
        return next(new ExpressError(403, "Administrator access is required to view this page."));
    }
    return next();
};

// Block suspended or banned user accounts from continuing active sessions.
module.exports.isActiveAccount = (req, res, next) => {
    if (!req.user || !req.isAuthenticated || !req.isAuthenticated()) {
        return next();
    }
    if (req.path === "/logout") {
        return next();
    }
    if (req.user.status === "suspended" || req.user.status === "banned") {
        const statusLabel = req.user.status;
        const reasonText = req.user.suspensionReason ? `: ${req.user.suspensionReason}` : "";
        return req.logout((err) => {
            if (err) return next(err);
            if (req.xhr || (req.headers.accept && req.headers.accept.includes("application/json") && !req.accepts("html"))) {
                return res.status(403).json({ error: `Account is ${statusLabel}${reasonText}` });
            }
            req.flash("error", `Your account has been ${statusLabel}${reasonText}. Contact support if you believe this is a mistake.`);
            return res.redirect("/login");
        });
    }
    return next();
};

// Middleware to authorize review deletion by verifying if the logged-in user is the author of the review.
module.exports.isReviewAuthor = async (req, res, next) => {
    try {
        const { id, reviewId } = req.params;
        if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(reviewId)) {
            req.flash("error", "Review you requested for does not exist!");
            return res.redirect("/listings");
        }
        const review = await Review.findById(reviewId);
        if (!review) {
            req.flash("error", "Review you requested for does not exist!");
            return res.redirect(`/listings/${id}`);
        }
        const isAllowed = Boolean(
            res.locals.currUser &&
            (review.author.equals(res.locals.currUser._id) || hasAdminOrDemoPrivilege(res.locals.currUser))
        );
        if (!isAllowed) {
            req.flash("error", "You do not have permission to delete this review!");
            return res.redirect(`/listings/${id}`);
        }
        return next();
    } catch (err) {
        return next(err);
    }
};

// Middleware to authorize booking modification by verifying if the logged-in user is the guest.
module.exports.isBookingGuest = async (req, res, next) => {
    try {
        const { bookingId } = req.params;
        const booking = await Booking.findById(bookingId);
        if (!booking) {
            req.flash("error", "Booking you requested for does not exist!");
            return res.redirect("/bookings");
        }
        if (!booking.guest || !res.locals.currUser || !booking.guest.equals(res.locals.currUser._id)) {
            req.flash("error", "You do not have permission to modify this booking!");
            return res.redirect("/bookings");
        }
        next();
    } catch (err) {
        next(err);
    }
};

// Middleware to restrict the "skip payment" quick-confirm route to the demo guest evaluation account.
module.exports.isGuestDemoUser = (req, res, next) => {
    if (process.env.NODE_ENV === "production" || process.env.ENABLE_DEMO_MODE !== "true"
        || !res.locals.currUser || res.locals.currUser.username !== "guest_user") {
        req.flash("error", "This quick-confirm option is only available on the guest evaluation account.");
        return res.redirect("/bookings");
    }
    next();
};

// Middleware to authorize booking modification by verifying if the logged-in user is the listing owner.
module.exports.isBookingOwner = async (req, res, next) => {
    try {
        const { bookingId } = req.params;
        const booking = await Booking.findById(bookingId).populate("listing");
        if (!booking) {
            req.flash("error", "Booking you requested for does not exist!");
            return res.redirect("/listings");
        }
        if (!booking.listing || !booking.listing.owner || !res.locals.currUser || !booking.listing.owner.equals(res.locals.currUser._id)) {
            req.flash("error", "You do not have permission to modify bookings for this listing!");
            return res.redirect(booking.listing ? `/listings/${booking.listing._id}` : "/listings");
        }
        next();
    } catch (err) {
        next(err);
    }
};

// Middleware to authorize booking cancellation/editing by verifying if the logged-in user is either the guest or the owner.
module.exports.isBookingGuestOrOwner = async (req, res, next) => {
    try {
        const { bookingId } = req.params;
        const booking = await Booking.findById(bookingId).populate("listing");
        if (!booking) {
            req.flash("error", "Booking you requested for does not exist!");
            return res.redirect("/bookings");
        }
        const isGuest = Boolean(booking.guest && res.locals.currUser && booking.guest.equals(res.locals.currUser._id));
        const isOwner = Boolean(booking.listing && booking.listing.owner && res.locals.currUser && booking.listing.owner.equals(res.locals.currUser._id));
        let isSharedPoolMember = false;
        if (!isGuest && !isOwner && req.method === "GET" && booking.isSharedBooking && booking.roomSharePool && res.locals.currUser) {
            const sharedPool = await RoomSharePool.findById(booking.roomSharePool).select("participants");
            if (sharedPool) {
                isSharedPoolMember = (sharedPool.participants || []).some(
                    (p) => p.user && p.user.equals(res.locals.currUser._id) && p.joinStatus === "accepted"
                );
            }
        }
        if (!isGuest && !isOwner && !isSharedPoolMember && !hasAdminOrDemoPrivilege(res.locals.currUser)) {
            req.flash("error", "You do not have permission to modify this booking!");
            return res.redirect("/bookings");
        }
        next();
    } catch (err) {
        next(err);
    }
};
