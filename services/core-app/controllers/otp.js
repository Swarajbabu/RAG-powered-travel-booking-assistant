const User = require("../models/user");
const bcrypt = require("bcrypt");
const { randomInt } = require("node:crypto");
const emailTransporter = require("../config/email");
const logger = require("../config/logger");

const OTP_LIFETIME_MS = 10 * 60 * 1000;
const RESEND_DELAY_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

function normalizeEmail(email) {
    return typeof email === "string" ? email.trim().toLowerCase() : "";
}

module.exports.renderRequestForm = (req, res) => {
    res.render("./users/otp_request.ejs", { title: "Request OTP" });
};

module.exports.requestOtp = async (req, res) => {
    const email = normalizeEmail(req.body.email);
    if (!email || email.length > 254) {
        req.flash("error", "Email is required.");
        return res.redirect("/login/otp/request");
    }

    try {
        const otp = randomInt(100000, 1000000).toString();
        const hash = await bcrypt.hash(otp, 10);
        const now = new Date();
        const user = await User.findOneAndUpdate({
            email,
            status: { $nin: ["suspended", "banned"] },
            $or: [{ otpRequestedAt: null }, { otpRequestedAt: { $lte: new Date(now.getTime() - RESEND_DELAY_MS) } }]
        }, {
            $set: {
                otpHash: hash,
                otpExpiresAt: new Date(now.getTime() + OTP_LIFETIME_MS),
                otpRequestedAt: now,
                otpAttempts: 0
            }
        }, { returnDocument: "after" });

        if (user) {
            try {
                await emailTransporter.sendMail({
                    from: process.env.SMTP_FROM || "Wanderlust <no-reply@wanderlust.com>",
                    to: user.email,
                    subject: "Your Wanderlust One-Time Password",
                    text: `Your verification code is ${otp}. It expires in 10 minutes.`
                });
            } catch (error) {
                await User.updateOne(
                    { _id: user._id, otpHash: hash },
                    { $unset: { otpHash: "", otpExpiresAt: "", otpRequestedAt: "", otpAttempts: "" } }
                );
                throw error;
            }
        }
    } catch (error) {
        logger.error(`OTP request handling failed (${error.name}).`);
    }

    req.flash("success", "If that email exists, a verification code has been sent.");
    req.session.otpEmail = email;
    res.redirect("/login/otp/verify");
};

module.exports.renderVerifyForm = (req, res) => {
    res.render("./users/otp_verify.ejs", { email: req.session.otpEmail || "", title: "Verify OTP" });
};

module.exports.verifyOtp = async (req, res) => {
    const email = normalizeEmail(req.body.email);
    const code = req.body.code;
    const invalid = () => {
        req.flash("error", "Invalid or expired verification code.");
        return res.redirect("/login/otp/verify");
    };
    if (!email || typeof code !== "string" || !/^\d{6}$/.test(code)) return invalid();

    const eligible = { status: { $nin: ["suspended", "banned"] } };
    const attempted = await User.findOneAndUpdate({
        email,
        ...eligible,
        otpHash: { $type: "string" },
        otpExpiresAt: { $gt: new Date() },
        $or: [{ otpAttempts: { $lt: MAX_OTP_ATTEMPTS } }, { otpAttempts: { $exists: false } }]
    }, { $inc: { otpAttempts: 1 } }, { returnDocument: "after" });
    if (!attempted || !await bcrypt.compare(code, attempted.otpHash)) return invalid();

    // Compare and consume the same challenge in one write, even across app instances.
    const user = await User.findOneAndUpdate({
        _id: attempted._id,
        ...eligible,
        otpHash: attempted.otpHash,
        otpExpiresAt: { $gt: new Date() }
    }, {
        $set: { emailVerified: true },
        $unset: { otpHash: "", otpExpiresAt: "", otpAttempts: "" }
    }, { returnDocument: "after" });
    if (!user) return invalid();

    req.login(user, (error) => {
        if (error) {
            logger.error(`OTP session creation failed (${error.name}).`);
            req.flash("error", "Error logging in user. Please try again.");
            return res.redirect("/login");
        }
        delete req.session.otpEmail;
        req.flash("success", attempted.emailVerified ? "Successfully logged in via OTP!" : "Email successfully verified! Welcome to Wanderlust.");
        res.redirect("/listings");
    });
};
