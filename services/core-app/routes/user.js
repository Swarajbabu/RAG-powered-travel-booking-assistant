const express = require("express");
const router = express.Router({ mergeParams: true });               //For to use req.perams true mergeParams 
const wrapAsync = require("../utils/wrapAsync.js");
const passport = require("passport");
const { saveRedirectUrl, isLoggedIn, isGuestDemoUser } = require("../middleware.js");
const rateLimit = require("express-rate-limit");

const userController = require("../controllers/user.js");
const otpController = require("../controllers/otp.js");

const authLimiter = process.env.NODE_ENV === "test"
    ? (req, res, next) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        limit: 10, // Limit each IP to 10 requests per 15 minutes
        handler: (req, res, next, options) => {
            req.flash("error", "Too many authentication attempts. Please try again after 15 minutes.");
            res.redirect(req.originalUrl);
        }
    });

const otpRequestLimiter = process.env.NODE_ENV === "test"
    ? (req, res, next) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000, // 15 minutes
        limit: 5, // Limit to 5 requests per 15 minutes
        handler: (req, res) => {
            req.flash("error", "Too many OTP requests. Please try again after 15 minutes.");
            res.redirect("/login/otp/request");
        }
    });

const otpVerifyLimiter = process.env.NODE_ENV === "test"
    ? (req, res, next) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 10,
        handler: (req, res) => {
            req.flash("error", "Too many OTP verification attempts. Please try again after 15 minutes.");
            res.redirect("/login/otp/verify");
        }
    });

// SignUp 
router.route("/signup")
    .get(userController.renderSignupForm)               // Showing signup form
    .post(authLimiter, wrapAsync(userController.Signup));            // signup


// middleware
const auth = passport.authenticate("local", {
    failureRedirect: "/login",
    failureFlash: true
})
// Login
router.route("/login")
    .get(userController.renderLoginForm)
    .post(saveRedirectUrl, authLimiter, auth, wrapAsync(userController.login));

// Guest Login (1-click evaluation access without credentials or OTP)
router.post("/guest-login", authLimiter, saveRedirectUrl, wrapAsync(userController.guestLogin));

// Clear Demo Data for the guest evaluation account
router.post("/guest-data/clear", isLoggedIn, isGuestDemoUser, wrapAsync(userController.clearGuestDemoData));

// Logout
router.post("/logout", userController.logout);

// Forgot Password
router.route("/forgot-password")
    .get(userController.renderForgotForm)
    .post(authLimiter, wrapAsync(userController.forgotPassword));

// Reset Password
router.route("/reset-password/:token")
    .get(wrapAsync(userController.renderResetForm))
    .post(authLimiter, wrapAsync(userController.resetPassword));

// Google OAuth
router.get("/auth/google", passport.authenticate("google", { scope: ["profile", "email"] }));

router.get("/auth/google/callback",
    saveRedirectUrl,
    passport.authenticate("google", { failureRedirect: "/login", failureFlash: true, keepSessionInfo: true }),
    userController.googleCallback
);

// OTP Login / Email Verification
router.route("/login/otp/request")
    .get(otpController.renderRequestForm)
    .post(otpRequestLimiter, wrapAsync(otpController.requestOtp));

router.route("/login/otp/verify")
    .get(otpController.renderVerifyForm)
    .post(otpVerifyLimiter, wrapAsync(otpController.verifyOtp));

// Wishlist & User Profile
router.post("/listings/:id/wishlist", isLoggedIn, wrapAsync(userController.toggleWishlist));
router.get("/wishlist", isLoggedIn, wrapAsync(userController.renderWishlist));

router.route("/profile")
    .get(isLoggedIn, wrapAsync(userController.renderProfile))
    .patch(isLoggedIn, wrapAsync(userController.updateProfile));

module.exports = router;