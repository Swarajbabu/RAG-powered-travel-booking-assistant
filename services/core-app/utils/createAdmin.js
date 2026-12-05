/**
 * Idempotent CLI utility to create or promote a Wanderlust administrator without wiping existing data.
 *
 * Usage (from services/core-app):
 *   Set ADMIN_USERNAME and ADMIN_EMAIL, then run node utils/createAdmin.js.
 *   A new account also requires ADMIN_PASSWORD.
 */
require("dotenv").config({ path: require("path").resolve(__dirname, "../../../.env") });
const mongoose = require("mongoose");
const User = require("../models/user");
const logger = require("../config/logger");

async function upsertAdmin() {
    const mongoUrl = process.env.MONGODB_ATLAS;
    if (!mongoUrl) {
        console.error("MONGODB_ATLAS is not configured in .env.");
        process.exit(1);
    }

    const username = process.env.ADMIN_USERNAME?.trim();
    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (!username || !email) {
        console.error("Set ADMIN_USERNAME and ADMIN_EMAIL explicitly.");
        process.exitCode = 1;
        return;
    }

    try {
        await mongoose.connect(mongoUrl);
        let admin = await User.findOne({ username, email });

        if (admin) {
            admin.role = "admin";
            admin.status = "active";
            admin.emailVerified = true;
            admin.suspensionReason = "";
            if (process.env.ADMIN_PASSWORD) {
                await admin.setPassword(password);
            }
            await admin.save();
            logger.info(`Promoted/updated existing admin user '${admin.username}' (${admin.email}).`);
            console.log(`Admin ready: username="${admin.username}", email="${admin.email}"`);
        } else {
            if (!password?.trim()) {
                throw new Error("Set ADMIN_PASSWORD when creating a new admin.");
            }
            const newAdmin = new User({
                username,
                email,
                emailVerified: true,
                role: "admin",
                status: "active"
            });
            admin = await User.register(newAdmin, password);
            logger.info(`Created new admin user '${admin.username}' (${admin.email}).`);
            console.log(`Admin created: username="${admin.username}", email="${admin.email}"`);
        }
    } catch (err) {
        logger.error("Failed to create/update admin user: " + err.message);
        console.error("Error:", err.message);
        process.exitCode = 1;
    } finally {
        await mongoose.connection.close();
    }
}

upsertAdmin();
