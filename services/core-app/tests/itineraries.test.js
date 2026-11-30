const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const Listing = require("../models/listing");
const User = require("../models/user");
const Booking = require("../models/booking");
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
    await mongoServer.stop();
});

describe("Saved itineraries and planner routes", () => {
    let travellerCookie;
    let otherCookie;
    let travellerUser;
    let hostUser;
    let manaliListing;

    beforeEach(async () => {
        await TripItinerary.deleteMany({});
        await Booking.deleteMany({});
        await Listing.deleteMany({});
        await User.deleteMany({});

        const resHost = await request(app).post("/signup").type("form").send({
            username: "itin_host",
            email: "itin_host@example.com",
            password: "password123"
        });
        expect(resHost.status).toBe(302);

        const resTrav = await request(app).post("/signup").type("form").send({
            username: "itin_trav",
            email: "itin_trav@example.com",
            password: "password123"
        });
        travellerCookie = resTrav.headers["set-cookie"];

        const resOther = await request(app).post("/signup").type("form").send({
            username: "itin_other",
            email: "itin_other@example.com",
            password: "password123"
        });
        otherCookie = resOther.headers["set-cookie"];

        await User.updateMany({}, { emailVerified: true });
        hostUser = await User.findOne({ username: "itin_host" });
        travellerUser = await User.findOne({ username: "itin_trav" });

        manaliListing = await Listing.create({
            title: "Himalayan Pine Cottage",
            description: "Mountain retreat",
            price: 2500,
            location: "Manali",
            country: "India",
            geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
            owner: hostUser._id
        });
    });

    test("Itinerary validation rejects days outside 1..14", async () => {
        const res = await request(app)
            .post("/itineraries/generate")
            .set("Cookie", travellerCookie)
            .type("form")
            .send({
                "itinerary[destination]": "Manali, India",
                "itinerary[days]": 30,
                "itinerary[dailyHours]": 8
            });

        expect(res.status).toBe(302);
        expect(await TripItinerary.countDocuments({})).toBe(0);
    });

    test("planner generation saves a response and forwards the selected count mode", async () => {
        const originalFetch = global.fetch;
        const originalPlannerUrl = process.env.PLANNER_SERVICE_URL;
        const originalPlannerSecret = process.env.PLANNER_SERVICE_SECRET;
        const originalPlannerTimeout = process.env.PLANNER_REQUEST_TIMEOUT_MS;
        const plan = {
            destination: "Manali, India",
            startCoordinates: null,
            days: 1,
            dailyStartTime: "09:00",
            dailyHours: 8,
            pace: "relaxed",
            paceSelection: "auto",
            travelMode: "driving",
            interests: ["Nature", "Photography"],
            countMode: "total",
            placesPerDay: null,
            totalPlaces: 1,
            startDate: null,
            dailyBudget: 3000,
            sourceProvider: "gemini",
            generatedContentNotice: "AI-generated suggestions; verify details before visiting.",
            warnings: ["Place photos are not included yet."],
            totalDistanceKm: 0,
            totalTravelMins: 0,
            averageVisitMins: 90,
            dayPlans: [{
                dayNumber: 1,
                theme: "Mountain highlights",
                pace: "relaxed",
                visitTimeMins: 90,
                transitionBufferMins: 0,
                plannedTimeMins: 90,
                availableTimeMins: 480,
                averageVisitMins: 90,
                workloadPercent: 19,
                estimatedDistanceKm: 0,
                estimatedTravelMins: 0,
                stops: [{
                    order: 1,
                    name: "Hadimba Temple",
                    category: "Heritage",
                    description: "A suggested local heritage stop.",
                    coordinates: null,
                    coordinateSource: null,
                    images: [],
                    bestTimeOfDay: "morning",
                    arrivalTime: "09:00",
                    durationMins: 90,
                    optional: false,
                    distanceFromPrevKm: 0,
                    travelMinsFromPrev: 0,
                    tips: "Check local entry details."
                }],
                foodRecommendations: [{ name: "Local cafe", dish: "Siddu", description: "A local food idea." }],
                shoppingRecommendations: [{ item: "Woolen craft", where: "Local market", description: "A shopping idea." }],
                photoSpots: [{ name: "Old Manali", tip: "Respect local privacy.", bestTimeOfDay: "evening" }]
            }]
        };

        process.env.PLANNER_SERVICE_URL = "http://127.0.0.1:8002";
        process.env.PLANNER_SERVICE_SECRET = "test-planner-secret";
        process.env.PLANNER_REQUEST_TIMEOUT_MS = "60000";
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: jest.fn().mockResolvedValue(plan)
        });

        try {
            const genRes = await request(app)
                .post("/itineraries/generate")
                .set("Cookie", travellerCookie)
                .type("form")
                .send({
                    "itinerary[destination]": "Manali, India",
                    "itinerary[days]": 1,
                    "itinerary[dailyHours]": 8,
                    "itinerary[dailyStartTime]": "09:00",
                    "itinerary[pace]": "auto",
                    "itinerary[travelMode]": "driving",
                    "itinerary[countMode]": "total",
                    "itinerary[totalPlaces]": 1,
                    "itinerary[dailyBudget]": 3000,
                    "itinerary[interests][]": ["Nature", "Photography"],
                    "itinerary[listingId]": manaliListing._id.toString()
                });

            expect(genRes.status).toBe(302);
            expect(genRes.headers.location).toMatch(/^\/itineraries\//);
            expect(global.fetch).toHaveBeenCalledTimes(1);
            const [, options] = global.fetch.mock.calls[0];
            expect(options.headers["X-Service-Secret"]).toBe("test-planner-secret");
            expect(JSON.parse(options.body)).toMatchObject({
                countMode: "total",
                totalPlaces: 1,
                pace: "auto",
                dailyBudget: 3000
            });

            const saved = await TripItinerary.findOne({ user: travellerUser._id });
            expect(saved).toBeTruthy();
            expect(saved.dayPlans[0].foodRecommendations[0].dish).toBe("Siddu");
            expect(saved.dayPlans[0].shoppingRecommendations[0].item).toBe("Woolen craft");
            expect(saved.dayPlans[0].photoSpots[0].name).toBe("Old Manali");
            expect(saved.dayPlans[0].stops[0].coordinates).toBeNull();
            expect(saved.paceSelection).toBe("auto");
            expect(saved.dayPlans[0].plannedTimeMins).toBe(90);
        } finally {
            global.fetch = originalFetch;
            if (originalPlannerUrl === undefined) delete process.env.PLANNER_SERVICE_URL;
            else process.env.PLANNER_SERVICE_URL = originalPlannerUrl;
            if (originalPlannerSecret === undefined) delete process.env.PLANNER_SERVICE_SECRET;
            else process.env.PLANNER_SERVICE_SECRET = originalPlannerSecret;
            if (originalPlannerTimeout === undefined) delete process.env.PLANNER_REQUEST_TIMEOUT_MS;
            else process.env.PLANNER_REQUEST_TIMEOUT_MS = originalPlannerTimeout;
        }
    });

    test("owners can list, view, and delete saved itineraries", async () => {
        const saved = await TripItinerary.create({
            user: travellerUser._id,
            destination: "Manali, India",
            days: 3,
            dayPlans: []
        });

        const listRes = await request(app)
            .get("/itineraries")
            .set("Cookie", travellerCookie);
        expect(listRes.status).toBe(200);
        expect(listRes.text).toContain("Manali, India");

        const showRes = await request(app)
            .get(`/itineraries/${saved._id}`)
            .set("Cookie", travellerCookie);
        expect(showRes.status).toBe(200);
        expect(showRes.text).toContain("Manali, India");

        const otherView = await request(app)
            .get(`/itineraries/${saved._id}`)
            .set("Cookie", otherCookie);
        expect(otherView.status).toBe(302);

        const otherDel = await request(app)
            .delete(`/itineraries/${saved._id}`)
            .set("Cookie", otherCookie);
        expect(otherDel.status).toBe(302);
        expect(await TripItinerary.findById(saved._id)).toBeTruthy();

        const ownerDel = await request(app)
            .delete(`/itineraries/${saved._id}`)
            .set("Cookie", travellerCookie);
        expect(ownerDel.status).toBe(302);
        expect(await TripItinerary.findById(saved._id)).toBeNull();
    });

    test("Booking-linked planner pre-fills destination and duration", async () => {
        const now = Date.now();
        const booking = await Booking.create({
            listing: manaliListing._id,
            guest: travellerUser._id,
            checkIn: new Date(now + 5 * 24 * 60 * 60 * 1000),
            checkOut: new Date(now + 8 * 24 * 60 * 60 * 1000),
            totalPrice: 8850,
            status: "confirmed"
        });

        const formRes = await request(app)
            .get(`/itineraries/new?bookingId=${booking._id}`)
            .set("Cookie", travellerCookie);

        expect(formRes.status).toBe(200);
        expect(formRes.text).toContain("Manali, India");
        expect(formRes.text).toContain(`value="${booking._id}"`);
        expect(formRes.text).not.toContain("Auto-filled from");
        expect(formRes.text).toContain(`value="3"`);
    });

    test("Listing-linked planner auto-fills destination, duration, pace, and matched interests", async () => {
        const cafeCastle = await Listing.create({
            title: "5-Day Heritage Palace & Artisan Cafe Stay",
            description: "Historic fort palace stay near traditional bazaars, local street food cafes, and panoramic sunset views.",
            location: "Jaipur",
            country: "India",
            price: 3500,
            category: "Castles",
            owner: travellerUser._id,
            geometry: { type: "Point", coordinates: [75.8267, 26.9239] }
        });

        const showRes = await request(app).get(`/listings/${cafeCastle._id}`);
        expect(showRes.status).toBe(200);
        expect(showRes.text).toContain(`data-listing-id="${cafeCastle._id}"`);

        const formRes = await request(app)
            .get(`/itineraries/new?listingId=${cafeCastle._id}`)
            .set("Cookie", travellerCookie);

        expect(formRes.status).toBe(200);
        expect(formRes.text).toContain("Jaipur, India");
        expect(formRes.text).toContain('value="5"');
        expect(formRes.text).not.toContain("Auto-filled from");
        expect(formRes.text).toContain('value="Heritage" id="interest_2" checked');
        expect(formRes.text).toContain('value="Food" id="interest_4" checked');
        expect(formRes.text).toContain('<option value="driving" selected>Cab / Car</option>');
        expect(formRes.text).toContain('value="auto" selected');
    });
});
