const User = require("../models/user.js");
const Listing = require("../models/listing.js");
const Booking = require("../models/booking.js");
const Itinerary = require("../models/itinerary.js");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob.js");
const RoomSharePool = require("../models/roomShare.js");
const CarPool = require("../models/carPool.js");
const Review = require("../models/review.js");
const RefundRequest = require("../models/refundRequest.js");
const PaymentReconciliation = require("../models/paymentReconciliation.js");
const mongoose = require("mongoose");
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const emailTransporter = require("../config/email");
const logger = require("../config/logger");
const { getSafeRedirectPath } = require("../utils/safeRedirect");

module.exports.renderSignupForm = (req, res) => {
    res.render("./users/signup.ejs", { title: "Sign Up" });
};

module.exports.Signup = async (req, res, next) => {
    try {
        const { username, email, password } = req.body;
        const normalizedEmail = (email || "").toLowerCase().trim();
        const newUser = new User({
            username,
            email: normalizedEmail,
            emailVerified: false,
            role: "user",
            status: "active"
        });
        const registeredUser = await User.register(newUser, password);

        // Generate verification OTP
        const otp = crypto.randomInt(100000, 1000000).toString();
        const salt = await bcrypt.genSalt(10);
        const hash = await bcrypt.hash(otp, salt);

        registeredUser.otpHash = hash;
        registeredUser.otpAttempts = 0;
        registeredUser.otpExpiresAt = Date.now() + 600000; // 10 minutes
        await registeredUser.save();

        // Email OTP
        const mailOptions = {
            from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
            to: registeredUser.email,
            subject: "Verify Your Email - Wanderlust",
            text: `Hello ${registeredUser.username},\n\nWelcome to Wanderlust! Please verify your email using the following OTP:\n\nOTP: ${otp}\n\nThis OTP is valid for 10 minutes.\n\nBest regards,\nThe Wanderlust Team`
        };
        await emailTransporter.sendMail(mailOptions);

        req.login(registeredUser, (err) => {
            if (err) {
                return next(err);
            }
            req.session.otpEmail = registeredUser.email;
            req.flash("success", "Welcome to Wanderlust! Please verify your email using the code sent to your inbox.");
            res.redirect("/login/otp/verify");
        });
    } catch (e) {
        if (e.code === 11000) {
            req.flash("error", "A user with that email or username is already registered.");
        } else if (e.name === "UserExistsError" || e.name === "MissingUsernameError" || e.name === "MissingPasswordError") {
            req.flash("error", e.message);
        } else {
            logger.error(`Signup failed (${e.name}): ${e.message}`);
            req.flash("error", "Unable to create your account right now. Please try again.");
        }
        res.redirect("/signup");
    }
};

module.exports.renderLoginForm = (req, res) => {
    res.render("./users/login.ejs", { title: "Log In" });
};

module.exports.login = async (req, res, next) => {
    if (req.user && (req.user.status === "suspended" || req.user.status === "banned")) {
        const statusLabel = req.user.status;
        const reasonText = req.user.suspensionReason ? `: ${req.user.suspensionReason}` : "";
        return req.logout((err) => {
            if (err) return next(err);
            req.flash("error", `Your account has been ${statusLabel}${reasonText}. Contact support if you believe this is a mistake.`);
            return res.redirect("/login");
        });
    }
    if (req.user && req.user._id) {
        await User.findByIdAndUpdate(req.user._id, { lastLoginAt: new Date() });
    }
    req.flash("success", "Welcome back to Wanderlust! You are logged in!");
    const fallbackUrl = req.user && req.user.role === "admin" ? "/admin" : "/listings";
    const redirectUrl = getSafeRedirectPath(res.locals.redirectUrl, fallbackUrl);
    if (req.session) delete req.session.redirectUrl;
    res.redirect(redirectUrl);
};

module.exports.logout = (req, res, next) => {
    req.logOut((err) => {
        if (err) {
            return next(err);
        }
        req.flash("success", "you are logged out!");
        res.redirect("/listings");
    });
};

module.exports.renderForgotForm = (req, res) => {
    res.render("./users/forgot.ejs", { title: "Forgot Password" });
};

function getResetTokenFilter(token) {
    if (!/^[a-f0-9]{40}$/.test(token)) return null;
    const digest = crypto.createHash("sha256").update(token).digest("hex");
    return {
        // Legacy plaintext links remain valid only until their originally issued expiry.
        resetPasswordToken: { $in: [digest, token] },
        resetPasswordExpires: { $gt: new Date() },
        status: { $nin: ["suspended", "banned"] }
    };
}

module.exports.forgotPassword = async (req, res) => {
    const { email } = req.body;
    const normalizedEmail = typeof email === "string" ? email.toLowerCase().trim() : "";
    const genericMsg = "If an account with that email address exists, password reset instructions have been sent.";
    const user = await User.findOne({ email: normalizedEmail, status: { $nin: ["suspended", "banned"] } });
    if (!user) {
        req.flash("success", genericMsg);
        return res.redirect("/login");
    }

    const token = crypto.randomBytes(20).toString("hex");
    const digest = crypto.createHash("sha256").update(token).digest("hex");
    user.resetPasswordToken = digest;
    user.resetPasswordExpires = Date.now() + 3600000; // 1 hour expiry
    await user.save();

    const origin = process.env.PUBLIC_APP_ORIGIN || `http://localhost:${process.env.PORT || 8080}`;
    const resetUrl = new URL(`/reset-password/${token}`, origin).toString();
    const mailOptions = {
        from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
        to: user.email,
        subject: "Wanderlust Password Reset Request",
        text: `You are receiving this because you (or someone else) have requested the reset of the password for your account.\n\n` +
              `Please click on the following link, or paste this into your browser to complete the process within 1 hour:\n\n` +
              `${resetUrl}\n\n` +
              `If you did not request this, please ignore this email and your password will remain unchanged.\n`
    };

    try {
        await emailTransporter.sendMail(mailOptions);
        req.flash("success", genericMsg);
    } catch (err) {
        await User.updateOne({ _id: user._id, resetPasswordToken: digest }, { $unset: { resetPasswordToken: "", resetPasswordExpires: "" } });
        logger.error(`Error sending reset password email: ${err.message}`);
        req.flash("error", "Failed to send password reset email. Please try again later.");
    }

    res.redirect("/login");
};

module.exports.renderResetForm = async (req, res) => {
    const { token } = req.params;
    const tokenFilter = getResetTokenFilter(token);
    const user = tokenFilter && await User.findOne(tokenFilter);

    if (!user) {
        req.flash("error", "Password reset token is invalid or has expired.");
        return res.redirect("/forgot-password");
    }

    res.render("./users/reset.ejs", { token, title: "Reset Password" });
};

module.exports.resetPassword = async (req, res) => {
    const { token } = req.params;
    const { password } = req.body;

    const tokenFilter = getResetTokenFilter(token);
    const user = tokenFilter && await User.findOne(tokenFilter);

    if (!user) {
        req.flash("error", "Password reset token is invalid or has expired.");
        return res.redirect("/forgot-password");
    }

    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
        req.flash("error", "Use a password from 8 to 128 characters.");
        return res.redirect(`/reset-password/${token}`);
    }

    await user.setPassword(password);
    const updated = await User.updateOne(
        { _id: user._id, ...tokenFilter, resetPasswordToken: user.resetPasswordToken, resetPasswordExpires: { $gt: new Date() } },
        { $set: { hash: user.hash, salt: user.salt }, $unset: { resetPasswordToken: "", resetPasswordExpires: "" } }
    );
    if (updated.modifiedCount === 0) {
        req.flash("error", "Password reset token is invalid or has expired.");
        return res.redirect("/forgot-password");
    }

    const mailOptions = {
        from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
        to: user.email,
        subject: "Your Wanderlust Password Has Been Reset",
        text: `Hello,\n\nThis is a confirmation that the password for your Wanderlust account (${user.email}) has just been changed.\n`
    };

    try {
        await emailTransporter.sendMail(mailOptions);
    } catch (err) {
        logger.error(`Error sending password reset confirmation email: ${err.message}`);
    }

    req.flash("success", "Success! Your password has been changed.");
    res.redirect("/login");
};

module.exports.googleCallback = async (req, res) => {
    const rawRedirect = res.locals.redirectUrl || (req.session && req.session.redirectUrl);
    const redirectUrl = getSafeRedirectPath(rawRedirect, "/listings");
    if (req.session) delete req.session.redirectUrl;
    res.redirect(redirectUrl);
};

module.exports.guestLogin = async (req, res, next) => {
    if (process.env.NODE_ENV === "production" || process.env.ENABLE_DEMO_MODE !== "true") {
        req.flash("error", "Guest evaluation is unavailable.");
        return res.redirect("/login");
    }
    try {
        let guestUser = await User.findOne({ username: "guest_user" });
        if (!guestUser) {
            guestUser = new User({
                username: "guest_user",
                email: "guest@wanderlust.com",
                emailVerified: true,
                role: "user"
            });
            await User.register(guestUser, process.env.DEMO_GUEST_PASSWORD || "GuestPass@2026");
            logger.info("Created guest demo user: guest_user");
        } else if (!guestUser.emailVerified) {
            guestUser.emailVerified = true;
            await guestUser.save();
        }

        const redirectUrl = getSafeRedirectPath(
            (req.body && req.body.redirectUrl) || (req.query && req.query.redirectUrl) || res.locals.redirectUrl || (req.session && req.session.redirectUrl),
            "/listings"
        );
        req.login(guestUser, (err) => {
            if (err) {
                return next(err);
            }
            req.flash("success", "Welcome, Guest Evaluator! You can explore, book stays, and test the platform.");
            if (req.session) delete req.session.redirectUrl;
            res.redirect(redirectUrl);
        });
    } catch (err) {
        logger.error("Guest login error: " + err.message);
        req.flash("error", "Unable to complete guest login. Please try again.");
        res.redirect("/login");
    }
};

module.exports.clearGuestDemoData = async (req, res) => {
    const guestUserId = req.user._id;
    await Promise.all([
        Booking.deleteMany({}),
        Itinerary.deleteMany({}),
        ItineraryGenerationJob.deleteMany({}),
        RoomSharePool.deleteMany({}),
        CarPool.deleteMany({}),
        RefundRequest.deleteMany({}),
        PaymentReconciliation.deleteMany({}),
        Review.deleteMany({ author: guestUserId }),
        Listing.deleteMany({ owner: guestUserId }),
        User.findByIdAndUpdate(guestUserId, { $set: { wishlist: [], bio: "", phone: "" } })
    ]);

    logger.info("Cleared all demo bookings, room shares, car pools, itineraries, and guest profile data");
    req.flash("success", "All demo bookings, room shares, car pools, and trips have been cleared.");
    const redirectUrl = getSafeRedirectPath(req.get("referer"), "/listings");
    return res.redirect(redirectUrl);
};

module.exports.toggleWishlist = async (req, res) => {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ error: "Invalid listing ID" });
    }
    const listingExists = await Listing.exists({ _id: id });
    if (!listingExists) {
        return res.status(404).json({ error: "Listing not found" });
    }

    const removed = await User.findOneAndUpdate(
        { _id: req.user._id, wishlist: id },
        { $pull: { wishlist: id } },
        { returnDocument: "after", select: "wishlist" }
    );
    if (removed) {
        return res.json({
            saved: false,
            count: removed.wishlist ? removed.wishlist.length : 0
        });
    }
    const added = await User.findByIdAndUpdate(
        req.user._id,
        { $addToSet: { wishlist: id } },
        { returnDocument: "after", select: "wishlist" }
    );
    return res.json({
        saved: true,
        count: added && added.wishlist ? added.wishlist.length : 0
    });
};

module.exports.renderWishlist = async (req, res) => {
    const user = await User.findById(req.user._id).populate("wishlist");
    const savedListings = (user && user.wishlist ? user.wishlist : []).filter(Boolean);
    res.render("./users/wishlist.ejs", { savedListings, title: "Saved Stays" });
};

module.exports.renderProfile = async (req, res) => {
    const [listingCount, bookingCount] = await Promise.all([
        Listing.countDocuments({ owner: req.user._id }),
        Booking.countDocuments({ guest: req.user._id })
    ]);
    res.render("./users/profile.ejs", {
        profileUser: req.user,
        listingCount,
        bookingCount,
        title: "My Profile"
    });
};

module.exports.updateProfile = async (req, res) => {
    const {
        bio,
        phone,
        currentPassword,
        newPassword,
        gender,
        preferredCompanionGender,
        travelStyle,
        sleepSchedule,
        smokingPreference,
        interests,
        languages
    } = req.body;
    const user = await User.findById(req.user._id);
    if (!user) {
        req.flash("error", "User not found.");
        return res.redirect("/login");
    }

    user.bio = typeof bio === "string" ? bio.trim().slice(0, 300) : user.bio;
    user.phone = typeof phone === "string" ? phone.trim().slice(0, 30) : user.phone;

    if (req.body._travelProfileSubmitted) {
        const cleanInterests = Array.isArray(interests)
            ? interests.map((s) => String(s).trim()).filter(Boolean)
            : (typeof interests === "string" && interests.trim() ? [interests.trim()] : []);
        const cleanLanguages = typeof languages === "string"
            ? languages.split(",").map((s) => s.trim()).filter(Boolean)
            : (Array.isArray(languages) ? languages.filter(Boolean) : ["English"]);

        user.travelProfile = {
            gender: ["prefer_not_to_say", "male", "female", "non_binary"].includes(gender) ? gender : "prefer_not_to_say",
            preferredCompanionGender: ["any", "same_gender"].includes(preferredCompanionGender) ? preferredCompanionGender : "any",
            travelStyle: ["budget", "balanced", "comfort", "adventure"].includes(travelStyle) ? travelStyle : "balanced",
            sleepSchedule: ["early_bird", "night_owl", "flexible"].includes(sleepSchedule) ? sleepSchedule : "flexible",
            smokingPreference: ["non_smoker", "smoker", "no_preference"].includes(smokingPreference) ? smokingPreference : "no_preference",
            interests: cleanInterests.slice(0, 10),
            languages: cleanLanguages.length > 0 ? cleanLanguages.slice(0, 6) : ["English"]
        };
    }

    await user.save();

    if (currentPassword && newPassword) {
        if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 128) {
            req.flash("error", "New password must be between 8 and 128 characters long.");
            return res.redirect("/profile");
        }
        try {
            await user.changePassword(currentPassword, newPassword);
            await user.save();
        } catch (err) {
            req.flash("error", "Current password is incorrect or password change failed.");
            return res.redirect("/profile");
        }
    }

    req.flash("success", "Profile updated successfully!");
    res.redirect("/profile");
};
