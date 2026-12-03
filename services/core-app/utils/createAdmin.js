/**
 * Idempotent CLI utility to create or promote a Wanderlust administrator without wiping existing data.
 *
 * Usage (from services/core-app):
 *   node utils/createAdmin.js
 * Or with custom env vars:
 *   $env:ADMIN_USERNAME="my_admin"; $env:ADMIN_EMAIL="admin@example.com"; $env:ADMIN_PASSWORD="StrongPassword123!"; node utils/createAdmin.js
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

    const username = (process.env.ADMIN_USERNAME || "wanderlust_admin").trim();
    const email = (process.env.ADMIN_EMAIL || "admin@wanderlust.com").trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD || "AdminPass@2026";

    try {
        await mongoose.connect(mongoUrl);
        let admin = await User.findOne({ $or: [{ username }, { email }] });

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
