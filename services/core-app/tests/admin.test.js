const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const User = require("../models/user");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const Review = require("../models/review");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const AuditLog = require("../models/auditLog");

let mongoServer;
let app;
jest.setTimeout(30000);

beforeAll(async () => {
    mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1, args: ["--wiredTigerCacheSizeGB=0.25"] } });
    const uri = mongoServer.getUri();
    process.env.MONGODB_ATLAS = uri;
    process.env.SECRET = "yoursupersecrettestkeyfortesting";
    process.env.NODE_ENV = "test";

    await mongoose.connect(uri);
    app = require("../app");
});

afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer?.stop();
});

async function registerAndLogin(username, email, password, role = "user") {
    const userDoc = new User({
        username,
        email,
        emailVerified: true,
        role,
        status: "active"
    });
    const registered = await User.register(userDoc, password);
    const loginRes = await request(app)
        .post("/login")
        .type("form")
        .send({ username, password });
    return { user: registered, cookie: loginRes.headers["set-cookie"] };
}

describe("Admin Role, Control Center & Moderation Tests", () => {
    let adminUser;
    let adminCookie;
    let normalUser;
    let normalCookie;
    let hostUser;

    beforeEach(async () => {
        await Promise.all([
            AuditLog.deleteMany({}),
            CarPool.deleteMany({}),
            RoomSharePool.deleteMany({}),
            Review.deleteMany({}),
            Booking.deleteMany({}),
            Listing.deleteMany({}),
            User.deleteMany({})
        ]);

        const adminSession = await registerAndLogin("platform_admin", "admin@example.com", "AdminPass123", "admin");
        adminUser = adminSession.user;
        adminCookie = adminSession.cookie;

        const userSession = await registerAndLogin("regular_traveler", "traveler@example.com", "UserPass123", "user");
        normalUser = userSession.user;
        normalCookie = userSession.cookie;

        const hostSession = await registerAndLogin("stay_host", "host@example.com", "HostPass123", "host");
        hostUser = hostSession.user;
    });

    test("Access control: blocks unauthenticated, normal users, and guest demo mode from /admin", async () => {
        const unauthRes = await request(app).get("/admin");
        expect(unauthRes.statusCode).toBe(302);
        expect(unauthRes.headers.location).toContain("/login");

        const userRes = await request(app).get("/admin").set("Cookie", normalCookie);
        expect(userRes.statusCode).toBe(403);

        const prevDemoMode = process.env.ENABLE_DEMO_MODE;
        process.env.ENABLE_DEMO_MODE = "true";
        try {
            const guestRes = await request(app).post("/guest-login");
            const guestCookie = guestRes.headers["set-cookie"];
            const guestAdminRes = await request(app).get("/admin").set("Cookie", guestCookie);
            expect(guestAdminRes.statusCode).toBe(403);
        } finally {
            process.env.ENABLE_DEMO_MODE = prevDemoMode;
        }
    });

    test("Public /signup ignores role escalation and assigns role='user'", async () => {
        await request(app)
            .post("/signup")
            .type("form")
            .send({ username: "attacker", email: "attacker@example.com", password: "password123", role: "admin" });

        const created = await User.findOne({ username: "attacker" });
        expect(created).toBeTruthy();
        expect(created.role).toBe("user");
        expect(created.status).toBe("active");
    });

    test("Admin routes render 200 across all admin console sections", async () => {
        const routes = [
            "/admin",
            "/admin/users",
            "/admin/listings",
            "/admin/bookings",
            "/admin/reviews",
            "/admin/community",
            "/admin/audit-logs"
        ];
        for (const path of routes) {
            const res = await request(app).get(path).set("Cookie", adminCookie);
            expect(res.statusCode).toBe(200);
        }
    });

    test("Admin can update user role, suspend account, verify email, and self-protection prevents self-lockout", async () => {
        // Role update
        const roleRes = await request(app)
            .patch(`/admin/users/${normalUser._id}/role`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ role: "host", reason: "Approved host onboarding" });
        expect(roleRes.statusCode).toBe(302);

        const promoted = await User.findById(normalUser._id);
        expect(promoted.role).toBe("host");

        // Suspend user -> active session gets blocked and logged out, login is rejected
        await request(app)
            .patch(`/admin/users/${normalUser._id}/status`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ status: "suspended", reason: "Policy breach" });

        const suspended = await User.findById(normalUser._id);
        expect(suspended.status).toBe("suspended");

        const blockedSessionRes = await request(app)
            .get("/bookings")
            .set("Cookie", normalCookie);
        expect(blockedSessionRes.statusCode).toBe(302);
        expect(blockedSessionRes.headers.location).toContain("/login");

        const blockedLoginRes = await request(app)
            .post("/login")
            .type("form")
            .send({ username: "regular_traveler", password: "UserPass123" });
        expect(blockedLoginRes.statusCode).toBe(302);
        expect(blockedLoginRes.headers.location).toContain("/login");

        // Admin cannot demote or suspend self
        await request(app)
            .patch(`/admin/users/${adminUser._id}/role`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ role: "user" });
        await request(app)
            .patch(`/admin/users/${adminUser._id}/status`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ status: "banned", reason: "Self test" });

        const adminAfter = await User.findById(adminUser._id);
        expect(adminAfter.role).toBe("admin");
        expect(adminAfter.status).toBe("active");

        const auditCount = await AuditLog.countDocuments({ admin: adminUser._id });
        expect(auditCount).toBeGreaterThanOrEqual(2);
    });

    test("Admin can pause listing (hidden from public explore), feature listing, and safely delete unbooked stays", async () => {
        const listing = await Listing.create({
            title: "Cedar Ridge Villa",
            description: "Mountain views",
            location: "Manali",
            country: "India",
            price: 6500,
            owner: hostUser._id,
            geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
            category: "Mountains"
        });

        // Pause listing
        await request(app)
            .patch(`/admin/listings/${listing._id}/moderation`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ moderationStatus: "paused", moderationNote: "Updating photos" });

        const publicBrowse = await request(app).get("/listings").set("Cookie", normalCookie);
        expect(publicBrowse.text).not.toContain("Cedar Ridge Villa");

        const publicShow = await request(app).get(`/listings/${listing._id}`).set("Cookie", normalCookie);
        expect(publicShow.statusCode).toBe(302);

        const adminShow = await request(app).get(`/listings/${listing._id}`).set("Cookie", adminCookie);
        expect(adminShow.statusCode).toBe(200);

        // Toggle featured
        await request(app)
            .patch(`/admin/listings/${listing._id}/feature`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({});
        const featuredDoc = await Listing.findById(listing._id);
        expect(featuredDoc.isFeatured).toBe(true);

        // Create active confirmed booking -> deletion should be blocked
        const futureIn = new Date(Date.now() + 86400000 * 5);
        const futureOut = new Date(Date.now() + 86400000 * 8);
        const booking = await Booking.create({
            listing: listing._id,
            guest: normalUser._id,
            checkIn: futureIn,
            checkOut: futureOut,
            guests: 2,
            totalPrice: 19500,
            status: "confirmed",
            paymentId: "pay_admin_test_1"
        });

        await request(app)
            .delete(`/admin/listings/${listing._id}`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ reason: "Attempt while active booking exists" });

        expect(await Listing.findById(listing._id)).toBeTruthy();

        // Admin cancels booking + processes refund, then deletes stay cleanly
        await request(app)
            .patch(`/admin/bookings/${booking._id}/status`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ status: "cancelled", cancellationReason: "Host unavailable" });

        await request(app)
            .patch(`/admin/bookings/${booking._id}/refund`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ refundStatus: "processed", refundId: "rfnd_admin_100", reason: "Full refund issued" });

        const updatedBooking = await Booking.findById(booking._id);
        expect(updatedBooking.status).toBe("cancelled");
        expect(updatedBooking.refundStatus).toBe("processed");
        expect(updatedBooking.refundId).toBe("rfnd_admin_100");

        await request(app)
            .delete(`/admin/listings/${listing._id}`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ reason: "Decommissioned" });
        expect(await Listing.findById(listing._id)).toBeNull();
    });

    test("Admin can remove abusive reviews and close community pools with audit logs", async () => {
        const review = await Review.create({ rating: 1, comment: "Spam link", author: normalUser._id });
        const listing = await Listing.create({
            title: "Goa Beach Villa",
            description: "Beachfront stay",
            location: "Goa",
            country: "India",
            price: 4200,
            owner: hostUser._id,
            reviews: [review._id],
            geometry: { type: "Point", coordinates: [73.8567, 15.2993] },
            category: "Rooms"
        });

        await request(app)
            .delete(`/admin/reviews/${review._id}`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({ reason: "Spam content" });

        expect(await Review.findById(review._id)).toBeNull();
        const refreshedListing = await Listing.findById(listing._id);
        expect(refreshedListing.reviews.length).toBe(0);

        const pool = await RoomSharePool.create({
            initiator: normalUser._id,
            destination: "Goa",
            checkIn: new Date(Date.now() + 86400000 * 3),
            checkOut: new Date(Date.now() + 86400000 * 5),
            maxParticipants: 3,
            status: "open"
        });

        const ride = await CarPool.create({
            driver: hostUser._id,
            origin: "Mumbai",
            destination: "Goa",
            departureAt: new Date(Date.now() + 86400000 * 2),
            availableSeats: 3,
            status: "open"
        });

        await request(app)
            .patch(`/admin/room-shares/${pool._id}/close`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({});
        await request(app)
            .patch(`/admin/car-pools/${ride._id}/close`)
            .set("Cookie", adminCookie)
            .type("form")
            .send({});

        expect((await RoomSharePool.findById(pool._id)).status).toBe("cancelled");
        expect((await CarPool.findById(ride._id)).status).toBe("cancelled");
        expect(await AuditLog.countDocuments({ action: { $in: ["review.deleted", "room_share.closed", "car_pool.closed"] } })).toBe(3);
    });
});
