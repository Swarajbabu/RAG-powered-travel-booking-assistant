const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const {
    isLoggedIn,
    isActiveAccount,
    isAdmin,
    validateAdminUserRole,
    validateAdminUserStatus,
    validateAdminListingModeration,
    validateAdminBookingStatus,
    validateAdminBookingRefund,
    validateAdminReason
} = require("../middleware.js");
const adminController = require("../controllers/admin.js");

router.use(isLoggedIn, isActiveAccount, isAdmin);

router.get("/", wrapAsync(adminController.renderDashboard));

router.get("/users", wrapAsync(adminController.renderUsers));
router.patch("/users/:id/role", validateAdminUserRole, wrapAsync(adminController.updateUserRole));
router.patch("/users/:id/status", validateAdminUserStatus, wrapAsync(adminController.updateUserStatus));
router.patch("/users/:id/verify", wrapAsync(adminController.verifyUserEmail));

router.get("/listings", wrapAsync(adminController.renderListings));
router.patch("/listings/:id/moderation", validateAdminListingModeration, wrapAsync(adminController.updateListingModeration));
router.patch("/listings/:id/feature", wrapAsync(adminController.toggleListingFeatured));
router.delete("/listings/:id", validateAdminReason, wrapAsync(adminController.deleteListing));

router.get("/bookings", wrapAsync(adminController.renderBookings));
router.patch("/bookings/:id/status", validateAdminBookingStatus, wrapAsync(adminController.updateBookingStatus));
router.patch("/bookings/:id/refund", validateAdminBookingRefund, wrapAsync(adminController.updateBookingRefund));

router.get("/reviews", wrapAsync(adminController.renderReviews));
router.delete("/reviews/:id", validateAdminReason, wrapAsync(adminController.deleteReview));

router.get("/community", wrapAsync(adminController.renderCommunity));
router.patch("/room-shares/:id/close", validateAdminReason, wrapAsync(adminController.closeRoomShare));
router.patch("/car-pools/:id/close", validateAdminReason, wrapAsync(adminController.closeCarPool));

router.get("/audit-logs", wrapAsync(adminController.renderAuditLogs));

module.exports = router;
