const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const { buildLiveChatContext } = require("../services/liveChatContext");

let mongoServer;
jest.setTimeout(30000);

beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
});

describe("Hybrid RAG Live-DB Context Service", () => {
    let hostUser;
    let guestA;
    let guestB;
    let adminUser;

    beforeEach(async () => {
        await Promise.all([
            CarPool.deleteMany({}),
            RoomSharePool.deleteMany({}),
            Booking.deleteMany({}),
            Listing.deleteMany({}),
            User.deleteMany({})
        ]);

        hostUser = await User.create({ username: "host1", email: "host1@example.com", role: "host", emailVerified: true });
        guestA = await User.create({ username: "guesta", email: "guesta@example.com", role: "user", emailVerified: true });
        guestB = await User.create({ username: "guestb", email: "guestb@example.com", role: "user", emailVerified: true });
        adminUser = await User.create({ username: "admin1", email: "admin1@example.com", role: "admin", emailVerified: true });
    });

    test("searches only approved stays and excludes paused/rejected stays", async () => {
        await Listing.create([
            {
                title: "Goa Palm Haven",
                location: "Goa",
                country: "India",
                price: 4200,
                owner: hostUser._id,
                category: "Rooms",
                moderationStatus: "approved",
                geometry: { type: "Point", coordinates: [73.8567, 15.2993] }
            },
            {
                title: "Hidden Paused Villa",
                location: "Goa",
                country: "India",
                price: 3000,
                owner: hostUser._id,
                category: "Rooms",
                moderationStatus: "paused",
                geometry: { type: "Point", coordinates: [73.8567, 15.2993] }
            }
        ]);

        const ctx = await buildLiveChatContext({
            question: "Show me stays in Goa under ₹4500",
            pageContext: "/listings",
            user: null
        });

        expect(ctx).toBeTruthy();
        expect(ctx.stays.matchingCount).toBe(1);
        expect(ctx.stays.results[0].title).toBe("Goa Palm Haven");
        expect(ctx.stays.results[0].nightlyWith18PercentGstInr).toBe(Math.round(4200 * 1.18));
    });

    test("resolves currentListing from pageContext and checks date window availability without leaking guest PII", async () => {
        const stay = await Listing.create({
            title: "Manali Snow Cottage",
            location: "Manali",
            country: "India",
            price: 6000,
            owner: hostUser._id,
            category: "Mountains",
            houseRules: "Quiet hours after 10 PM",
            geometry: { type: "Point", coordinates: [77.1892, 32.2432] }
        });

        await Booking.create({
            listing: stay._id,
            guest: guestB._id,
            checkIn: new Date("2026-12-20"),
            checkOut: new Date("2026-12-23"),
            totalPrice: 21240,
            status: "confirmed"
        });

        const busyCtx = await buildLiveChatContext({
            question: "Is this stay available from 2026-12-21 to 2026-12-22?",
            pageContext: `/listings/${stay._id}`,
            user: guestA
        });

        expect(busyCtx.currentListing.title).toBe("Manali Snow Cottage");
        expect(busyCtx.currentListing.requestedWindowAvailable).toBe(false);
        expect(JSON.stringify(busyCtx)).not.toContain("guestb@example.com");

        const freeCtx = await buildLiveChatContext({
            question: "Is this stay available from 2026-12-26 to 2026-12-28?",
            pageContext: `/listings/${stay._id}`,
            user: guestA
        });
        expect(freeCtx.currentListing.requestedWindowAvailable).toBe(true);
    });

    test("gates personal bookings by session user and blocks non-admins from adminOverview", async () => {
        const stay = await Listing.create({
            title: "Jaipur Haveli",
            location: "Jaipur",
            country: "India",
            price: 5000,
            owner: hostUser._id,
            category: "Iconic Cities",
            geometry: { type: "Point", coordinates: [75.7873, 26.9124] }
        });

        await Booking.create([
            {
                listing: stay._id,
                guest: guestA._id,
                checkIn: new Date("2026-12-10"),
                checkOut: new Date("2026-12-12"),
                totalPrice: 11800,
                status: "confirmed"
            },
            {
                listing: stay._id,
                guest: guestB._id,
                checkIn: new Date("2026-12-15"),
                checkOut: new Date("2026-12-17"),
                totalPrice: 11800,
                status: "cancelled",
                refundStatus: "pending"
            }
        ]);

        const anonCtx = await buildLiveChatContext({
            question: "What is the status of my booking?",
            pageContext: "/listings",
            user: null
        });
        expect(anonCtx.personal.authRequired).toBe(true);

        const userCtx = await buildLiveChatContext({
            question: "Show my booking status and admin platform stats",
            pageContext: "/bookings",
            user: guestA
        });
        expect(userCtx.personal.authRequired).toBe(false);
        expect(userCtx.personal.recentBookings.length).toBe(1);
        expect(userCtx.personal.recentBookings[0].status).toBe("confirmed");
        expect(userCtx.adminOverview).toBeUndefined();

        const adminCtx = await buildLiveChatContext({
            question: "Show admin platform stats and pending refund queue",
            pageContext: "/admin",
            user: adminUser
        });
        expect(adminCtx.adminOverview).toBeTruthy();
        expect(adminCtx.adminOverview.pendingRefunds).toBe(1);
    });
});
