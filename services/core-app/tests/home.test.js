const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const Listing = require("../models/listing");
const Review = require("../models/review");
const User = require("../models/user");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const TripItinerary = require("../models/itinerary");

let mongoServer;
let app;

beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    process.env.MONGODB_ATLAS = uri;
    process.env.SECRET = "yoursupersecrettestkeyfortesting";
    process.env.NODE_ENV = "test";

    await mongoose.connect(uri);
    app = require("../app");
});

afterAll(async () => {
    await mongoose.disconnect();
    if (mongoServer) {
        await mongoServer.stop();
    }
});

describe("Public Homepage (GET /) & User Dashboard (GET /dashboard)", () => {
    let travellerCookie;
    let hostUser;
    let travellerUser;
    let approvedListing;

    beforeAll(async () => {
        await User.deleteMany({});

        await request(app).post("/signup").type("form").send({
            username: "home_host",
            email: "home_host@example.com",
            password: "password123"
        });

        const resTrav = await request(app).post("/signup").type("form").send({
            username: "home_trav",
            email: "home_trav@example.com",
            password: "password123"
        });
        travellerCookie = resTrav.headers["set-cookie"];

        await User.updateMany({}, { emailVerified: true });
        hostUser = await User.findOne({ username: "home_host" });
        travellerUser = await User.findOne({ username: "home_trav" });
    }, 15000);

    beforeEach(async () => {
        await Promise.all([
            TripItinerary.deleteMany({}),
            CarPool.deleteMany({}),
            RoomSharePool.deleteMany({}),
            Booking.deleteMany({}),
            Review.deleteMany({}),
            Listing.deleteMany({})
        ]);
        await User.findByIdAndUpdate(travellerUser._id, {
            role: "user",
            wishlist: [],
            bio: "",
            "travelProfile.interests": []
        });

        const review = await Review.create({
            rating: 5,
            comment: "Spotless ghats view and seamless check-in.",
            author: travellerUser._id
        });

        approvedListing = await Listing.create({
            title: "Sunrise Ganga Haveli",
            description: "Peaceful riverside stay",
            price: 3000,
            location: "Varanasi",
            country: "India",
            category: "Rooms",
            isFeatured: true,
            moderationStatus: "approved",
            reviews: [review._id],
            geometry: { type: "Point", coordinates: [83.0062, 25.3176] },
            owner: hostUser._id
        });

        await Listing.create({
            title: "Hidden Pending Villa",
            description: "Not yet approved",
            price: 5000,
            location: "Goa",
            country: "India",
            category: "Rooms",
            moderationStatus: "pending",
            geometry: { type: "Point", coordinates: [73.8567, 15.2993] },
            owner: hostUser._id
        });

        const futureStart = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
        const futureEnd = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000);

        await RoomSharePool.create({
            listing: approvedListing._id,
            initiator: hostUser._id,
            checkIn: futureStart,
            checkOut: futureEnd,
            maxParticipants: 3,
            pricePerPerson: 1800,
            status: "open",
            participants: [{ user: hostUser._id, role: "initiator", joinStatus: "accepted" }]
        });

        await CarPool.create({
            driver: hostUser._id,
            origin: "Lucknow",
            destination: "Varanasi",
            departureAt: futureStart,
            availableSeats: 2,
            pricePerSeat: 650,
            status: "open"
        });
    });

    test("Public homepage renders product story, multi-vertical search tabs, featured stays, and real DB reviews", async () => {
        const res = await request(app).get("/");

        expect(res.status).toBe(200);
        expect(res.text).toContain("Four connected ways Wanderlust helps you travel");
        expect(res.text).toContain("From search to itinerary in four clear steps");
        expect(res.text).toContain('role="tablist" aria-label="Search travel services"');
        expect(res.text).toContain("Sunrise Ganga Haveli");
        expect(res.text).not.toContain("Hidden Pending Villa");
        expect(res.text).toContain("Spotless ghats view and seamless check-in.");
        expect(res.text).toContain("Lucknow &rarr; Varanasi");
        expect(res.text).toContain("3,540 incl. GST");
        expect(res.text).toContain('href="/guest-login"');
    });

    test("GET /dashboard requires authentication and redirects guests to /login", async () => {
        const res = await request(app).get("/dashboard");
        expect(res.status).toBe(302);
        expect(res.headers.location).toBe("/login");
    });

    test("Dedicated user dashboard renders real user metrics, charts, notifications, wishlist, and itineraries", async () => {
        const now = Date.now();
        await Booking.create({
            listing: approvedListing._id,
            guest: travellerUser._id,
            checkIn: new Date(now + 2 * 24 * 60 * 60 * 1000),
            checkOut: new Date(now + 4 * 24 * 60 * 60 * 1000),
            basePrice: 6000,
            taxAmount: 1080,
            totalPrice: 7080,
            status: "confirmed"
        });

        await Booking.create({
            listing: approvedListing._id,
            guest: travellerUser._id,
            checkIn: new Date(now + 10 * 24 * 60 * 60 * 1000),
            checkOut: new Date(now + 12 * 24 * 60 * 60 * 1000),
            basePrice: 6000,
            taxAmount: 1080,
            totalPrice: 7080,
            status: "pending",
            expiresAt: new Date(now + 20 * 60 * 1000)
        });

        await TripItinerary.create({
            user: travellerUser._id,
            destination: "Varanasi, Uttar Pradesh",
            days: 3,
            dailyStartTime: "09:00",
            dailyHours: 8,
            pace: "balanced",
            travelMode: "driving",
            totalDistanceKm: 18.5,
            dayPlans: []
        });

        await User.findByIdAndUpdate(travellerUser._id, {
            $addToSet: { wishlist: approvedListing._id },
            bio: "Love slow heritage travel",
            "travelProfile.interests": ["Heritage"]
        });

        const homeRes = await request(app).get("/").set("Cookie", travellerCookie);
        expect(homeRes.status).toBe(200);
        expect(homeRes.text).toContain('href="/dashboard"');
        expect(homeRes.text).toContain("Open my dashboard");

        const dashRes = await request(app).get("/dashboard").set("Cookie", travellerCookie);
        expect(dashRes.status).toBe(200);
        expect(dashRes.text).toContain("Welcome back, home_trav");
        expect(dashRes.text).toContain("Booking &amp; spend breakdown");
        expect(dashRes.text).toContain("Platform engagement &amp; profile readiness");
        expect(dashRes.text).toContain("Pending payment for Sunrise Ganga Haveli");
        expect(dashRes.text).toContain("Varanasi, Uttar Pradesh");
        expect(dashRes.text).toContain("Saved stays (Wishlist)");
        expect(dashRes.text).not.toContain("Admin console");

        await User.findByIdAndUpdate(travellerUser._id, { role: "admin" });
        const adminDashRes = await request(app).get("/dashboard").set("Cookie", travellerCookie);
        expect(adminDashRes.status).toBe(200);
        expect(adminDashRes.text).toContain('href="/admin"');
        expect(adminDashRes.text).toContain("Admin console");
    });
});
