require("dotenv").config({ path: require("path").resolve(__dirname, "../../../.env") });
const mongoose = require("mongoose");
const initData = require("./data");
const Listing = require("../models/listing");
const User = require("../models/user");
const Review = require("../models/review");
const Booking = require("../models/booking");
const logger = require("../config/logger");

const initDB = async () => {
    const seedUri = process.env.SEED_MONGODB_URI;
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (process.env.NODE_ENV === "production" || !seedUri || seedUri === process.env.MONGODB_ATLAS || !adminPassword?.trim()) {
        logger.error("Demo seed requires a separate SEED_MONGODB_URI and ADMIN_PASSWORD outside production.");
        process.exitCode = 1;
        return;
    }

    try {
        await mongoose.connect(seedUri, { dbName: "wanderlust_demo" });
        if (mongoose.connection.name !== "wanderlust_demo") {
            throw new Error("Unexpected demo database name.");
        }
        logger.info("Connected to MongoDB for initialization: " + mongoose.connection.name);

        // 1. Wipe all existing data in the database
        logger.info("Purging existing database collections...");
        await Review.deleteMany({});
        await Booking.deleteMany({});
        await Listing.deleteMany({});
        await User.deleteMany({});
        logger.info("Successfully cleared Reviews, Bookings, Listings, and Users.");

        // 2. Create the Host user (Wonderlust_host)
        const hostUser = new User({
            username: "Wonderlust_host",
            email: "host@wanderlust.com",
            emailVerified: true,
            role: "host"
        });
        const registeredHost = await User.register(hostUser, process.env.DEMO_HOST_PASSWORD || "HostPass@2026");
        logger.info(`Created Wonderlust Host user: ${registeredHost.username} (ID: ${registeredHost._id})`);

        // 3. Create the Guest user (guest_user)
        const guestUser = new User({
            username: "guest_user",
            email: "guest@wanderlust.com",
            emailVerified: true,
            role: "user"
        });
        const registeredGuest = await User.register(guestUser, process.env.DEMO_GUEST_PASSWORD || "GuestPass@2026");
        logger.info(`Created Guest user: ${registeredGuest.username} (ID: ${registeredGuest._id})`);

        // 3b. Create the Platform Admin user (wanderlust_admin)
        const adminUser = new User({
            username: process.env.ADMIN_USERNAME || "wanderlust_admin",
            email: (process.env.ADMIN_EMAIL || "admin@wanderlust.com").toLowerCase(),
            emailVerified: true,
            role: "admin",
            status: "active"
        });
        const registeredAdmin = await User.register(adminUser, adminPassword);
        logger.info(`Created Admin user: ${registeredAdmin.username} (ID: ${registeredAdmin._id})`);

        // 4. Map the host user's ID to all listings and ensure schema compliance
        const listingsToInsert = initData.data.map((obj) => ({
            ...obj,
            owner: registeredHost._id,
            image: obj.image || (obj.images && obj.images[0]) || { url: "", filename: "listingimage" },
            images: obj.images && obj.images.length >= 5 ? obj.images : [
                obj.image,
                obj.image,
                obj.image,
                obj.image,
                obj.image
            ],
            reviews: [],
            country: obj.country || "India",
            geometry: obj.geometry || {
                type: "Point",
                coordinates: [78.4867, 17.3850]
            },
            category: obj.category || "Rooms",
            allowRoomSharing: (obj.maxGuests || 4) >= 2
        }));

        // 5. Insert seeded Indian listings
        const inserted = await Listing.insertMany(listingsToInsert);
        logger.info(`Data initialization complete! Seeded ${inserted.length} Indian destination listings into '${mongoose.connection.name}' database.`);
        logger.info(`All ${inserted.length} listings are owned by host '${registeredHost.username}' (${registeredHost._id}).`);
    } catch (err) {
        logger.error("Database initialization error: " + err.message);
        process.exitCode = 1;
    } finally {
        await mongoose.connection.close();
        logger.info("Database connection closed.");
    }
};

initDB();
