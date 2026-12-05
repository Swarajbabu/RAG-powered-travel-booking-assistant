const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const Listing = require("../models/listing");
const User = require("../models/user");
const Booking = require("../models/booking");
const TripItinerary = require("../models/itinerary");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");

let mongoServer;
let app;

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
    if (mongoServer) {
        await mongoServer.stop();
    }
});

describe("Saved itineraries and planner routes", () => {
    let travellerCookie;
    let otherCookie;
    let travellerUser;
    let hostUser;
    let manaliListing;

    beforeEach(async () => {
        await ItineraryGenerationJob.deleteMany({});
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

    test("Itinerary validation rejects days outside 1..7", async () => {
        const res = await request(app)
            .post("/itineraries/generate")
            .set("Cookie", travellerCookie)
            .type("form")
            .send({
                "itinerary[destination]": "Manali, India",
                "itinerary[days]": 8,
                "itinerary[dailyHours]": 8
            });

        expect(res.status).toBe(302);
        expect(await TripItinerary.countDocuments({})).toBe(0);
    });

    test("an expired generation lease can be reclaimed once and rejects delayed worker progress", async () => {
        const { claimGenerationJob, updateGenerationProgress } = require("../services/itineraryGenerationJobs");
        const queued = await ItineraryGenerationJob.create({
            user: travellerUser._id,
            plannerRequest: { destination: "Manali", days: 1 }
        });
        const first = await claimGenerationJob(queued._id);
        expect(first.attemptId).toBeTruthy();
        expect(await claimGenerationJob(queued._id)).toBeNull();

        await ItineraryGenerationJob.updateOne({ _id: queued._id }, { $set: { leaseUntil: new Date(Date.now() - 1000) } });
        const results = await Promise.all([claimGenerationJob(queued._id), claimGenerationJob(queued._id)]);
        const [recovered] = results.filter(Boolean);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(recovered.attempts).toBe(2);
        expect(recovered.attemptId).not.toBe(first.attemptId);

        const progress = {
            stage: "place_meal_recommendations",
            status: "running",
            progressPercent: 12,
            message: "Finding places."
        };
        await expect(updateGenerationProgress(queued._id, progress, first.attemptId)).rejects.toMatchObject({ statusCode: 409 });
        await expect(updateGenerationProgress(queued._id, progress, recovered.attemptId)).resolves.toMatchObject({ progressPercent: 12 });
    });

    test("generation status is visible only to the job owner", async () => {
        const job = await ItineraryGenerationJob.create({
            user: travellerUser._id,
            plannerRequest: { destination: "Manali, India" }
        });

        const ownerPage = await request(app)
            .get(`/itineraries/generation/${job._id}`)
            .set("Cookie", travellerCookie);
        const ownerStatus = await request(app)
            .get(`/itineraries/generation/${job._id}/status`)
            .set("Cookie", travellerCookie);
        const otherStatus = await request(app)
            .get(`/itineraries/generation/${job._id}/status`)
            .set("Cookie", otherCookie);

        expect(ownerPage.status).toBe(200);
        expect(ownerPage.text).toContain("Finding places and meals");
        expect(ownerPage.text).toContain("data-orch-agents");
        expect(ownerPage.text).toContain("Requirement Processing Agent");
        expect(ownerStatus.status).toBe(200);
        expect(ownerStatus.body.status).toBe("queued");
        expect(otherStatus.status).toBe(404);
    });

    test("retrying a failed generation reuses its saved trip request and remains owner-only", async () => {
        const plannerRequest = {
            destination: "Varanasi, India",
            days: 3,
            countMode: "total",
            totalPlaces: 8,
            interests: ["Heritage", "Food"]
        };
        const failedJob = await ItineraryGenerationJob.create({
            user: travellerUser._id,
            booking: null,
            listing: manaliListing._id,
            plannerRequest,
            status: "failed",
            errorMessage: "Place research did not finish."
        });

        const retryResponse = await request(app)
            .post(`/itineraries/generation/${failedJob._id}/retry`)
            .set("Cookie", travellerCookie);
        expect(retryResponse.status).toBe(302);
        expect(retryResponse.headers.location).toMatch(/^\/itineraries\/generation\//);
        const retryId = retryResponse.headers.location.split("/").pop();
        const retryJob = await ItineraryGenerationJob.findById(retryId);
        expect(retryJob.plannerRequest).toEqual(plannerRequest);
        expect(retryJob.user.toString()).toBe(travellerUser._id.toString());

        const denied = await request(app)
            .post(`/itineraries/generation/${failedJob._id}/retry`)
            .set("Cookie", otherCookie);
        expect(denied.status).toBe(404);
    });

    test("planner progress callbacks update orchestration activeAgents for the status API", async () => {
        const originalPlannerSecret = process.env.PLANNER_SERVICE_SECRET;
        process.env.PLANNER_SERVICE_SECRET = "test-planner-secret";
        try {
            const job = await ItineraryGenerationJob.create({
                user: travellerUser._id,
                plannerRequest: { destination: "Jaipur, India", days: 2 }
            });
            const callbackRes = await request(app)
                .post("/internal/itinerary-progress")
                .set("X-Service-Secret", "test-planner-secret")
                .send({
                    jobId: job._id.toString(),
                    stage: "place_meal_recommendations",
                    status: "running",
                    progressPercent: 28,
                    message: "Researching Amber Fort",
                    orchestration: {
                        phaseLabel: "Researching Amber Fort",
                        totalPlaces: 4,
                        completedPlaces: 1,
                        runningPlaces: 2,
                        pendingPlaces: 1,
                        activeWorkers: [
                            { workerId: "worker-1", placeName: "Amber Fort", dayNumber: 1, status: "running" },
                            { workerId: "worker-2", placeName: "Hawa Mahal", dayNumber: 1, status: "running" }
                        ],
                        activeAgents: [
                            { id: "worker-1", name: "Place Research Worker 1", detail: "Researching Amber Fort (Day 1)", status: "running" },
                            { id: "worker-2", name: "Place Research Worker 2", detail: "Researching Hawa Mahal (Day 1)", status: "running" }
                        ]
                    }
                });
            expect(callbackRes.status).toBe(202);

            const ownerStatus = await request(app)
                .get(`/itineraries/generation/${job._id}/status`)
                .set("Cookie", travellerCookie);
            expect(ownerStatus.status).toBe(200);
            expect(ownerStatus.body.orchestration.activeAgents).toHaveLength(2);
            expect(ownerStatus.body.orchestration.activeAgents[0].name).toBe("Place Research Worker 1");

            const ownerPage = await request(app)
                .get(`/itineraries/generation/${job._id}`)
                .set("Cookie", travellerCookie);
            expect(ownerPage.status).toBe(200);
            expect(ownerPage.text).toContain("Place Research Worker 1");
            expect(ownerPage.text).toContain("Researching Amber Fort (Day 1)");
        } finally {
            if (originalPlannerSecret === undefined) delete process.env.PLANNER_SERVICE_SECRET;
            else process.env.PLANNER_SERVICE_SECRET = originalPlannerSecret;
        }
    });

    test("planner progress callbacks require the internal service secret", async () => {
        const originalPlannerSecret = process.env.PLANNER_SERVICE_SECRET;
        process.env.PLANNER_SERVICE_SECRET = "test-planner-secret";
        try {
            const response = await request(app)
                .post("/internal/itinerary-progress")
                .set("X-Service-Secret", "incorrect-secret")
                .send({
                    jobId: new mongoose.Types.ObjectId().toString(),
                    stage: "place_meal_recommendations",
                    status: "running",
                    progressPercent: 12,
                    message: "Generating suggestions."
                });

            expect(response.status).toBe(401);
            expect(response.body.error).toBe("Planner progress authentication failed.");
        } finally {
            if (originalPlannerSecret === undefined) delete process.env.PLANNER_SERVICE_SECRET;
            else process.env.PLANNER_SERVICE_SECRET = originalPlannerSecret;
        }
    });

    test("planner generation saves a response and forwards the selected count mode", async () => {
        const originalFetch = global.fetch;
        const originalPlannerUrl = process.env.PLANNER_SERVICE_URL;
        const originalPlannerSecret = process.env.PLANNER_SERVICE_SECRET;
        const originalPlannerTimeout = process.env.PLANNER_REQUEST_TIMEOUT_MS;
        const originalProgressCallbackUrl = process.env.PLANNER_PROGRESS_CALLBACK_URL;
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
            foodPreference: "Vegetarian",
            startingArea: "Old Manali",
            weatherStatus: "unavailable",
            itineraryCheck: {
                status: "passed",
                uniquePlaceCount: 1,
                duplicatePlaceCount: 0,
                scheduledStopCount: 1,
                optionalStopCount: 0,
                expectedDayCount: 1,
                returnedDayCount: 1,
                allDaysWithinWindow: true,
                warnings: []
            },
            agentTrace: [{
                stage: "attraction_recommendations",
                status: "completed",
                source: "groq",
                durationMs: 16,
                message: "Generated and validated one attraction."
            }, {
                stage: "meal_recommendations",
                status: "completed",
                source: "groq",
                durationMs: 8,
                message: "Generated meal ideas."
            }, {
                stage: "map_and_route_estimates",
                status: "completed",
                source: "mapbox",
                durationMs: 5,
                message: "Routes were estimated."
            }, {
                stage: "image_enrichment",
                status: "completed",
                source: "wikimedia_commons",
                durationMs: 10,
                message: "Images were resolved."
            }, {
                stage: "schedule_and_itinerary_checks",
                status: "completed",
                source: "orchestrator",
                durationMs: 12,
                message: "Schedule validation passed."
            }, {
                stage: "daily_cost_estimates",
                status: "completed",
                source: "core",
                durationMs: 1,
                message: "Cost estimates were generated."
            }],
            sourceProvider: "groq",
            generatedContentNotice: "AI-generated suggestions; verify details before visiting.",
            warnings: ["4 image(s) use the local placeholder."],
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
                estimatedCostRange: {
                    lowInr: 100,
                    highInr: 200,
                    label: "AI estimate"
                },
                costEstimateBasis: "AI estimate",
                meals: [{
                    type: "meal",
                    name: "Local breakfast",
                    mealPeriod: "breakfast",
                    locationName: "Old Manali",
                    estimatedCostRange: {
                        lowInr: 80,
                        highInr: 120,
                        label: "AI estimate"
                    }
                }],
                warnings: [],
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
                    tips: "Check local entry details.",
                    locationName: "Hadimba Temple, Manali",
                    whyForYou: "A peaceful heritage visit among cedar trees.",
                    whatToCarry: ["Water"],
                    imageUrl: "/images/itinerary-placeholder.svg",
                    imageCredit: "Wanderlust placeholder",
                    imageCreditUrl: "",
                    directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Hadimba",
                    estimatedCostRange: {
                        lowInr: 100,
                        highInr: 200,
                        label: "AI estimate"
                    },
                    foods: [{
                        type: "food",
                        name: "Siddu",
                        description: "A local steamed bread.",
                        locationName: "Old Manali",
                        coordinates: null,
                        coordinateSource: null,
                        imageUrl: "/images/itinerary-placeholder.svg",
                        imageCredit: "Wanderlust placeholder",
                        imageCreditUrl: "",
                        directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Siddu"
                    }],
                    shoppingItems: [{
                        type: "local_favorite",
                        name: "Local craft",
                        locationName: "Old Manali Market",
                        imageUrl: "/images/itinerary-placeholder.svg",
                        imageCredit: "Wanderlust placeholder",
                        imageCreditUrl: "",
                        directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Craft"
                    }],
                    localFavorites: [{
                        type: "local_favorite",
                        name: "Local craft",
                        locationName: "Old Manali Market",
                        imageUrl: "/images/itinerary-placeholder.svg",
                        imageCredit: "Wanderlust placeholder",
                        imageCreditUrl: "",
                        directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Craft"
                    }]
                }],
                foodRecommendations: [{ name: "Local cafe", dish: "Siddu", description: "A local food idea." }],
                shoppingRecommendations: [{ item: "Woolen craft", where: "Local market", description: "A shopping idea." }],
                photoSpots: [{ name: "Old Manali", tip: "Respect local privacy.", bestTimeOfDay: "evening" }]
            }]
        };

        process.env.PLANNER_SERVICE_URL = "http://127.0.0.1:8002";
        process.env.PLANNER_SERVICE_SECRET = "test-planner-secret";
        process.env.PLANNER_REQUEST_TIMEOUT_MS = "60000";
        process.env.PLANNER_PROGRESS_CALLBACK_URL = "http://localhost:8080/internal/itinerary-progress";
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
                    "itinerary[foodPreference]": "Vegetarian",
                    "itinerary[startingArea]": "Old Manali",
                    "itinerary[interests][]": ["Nature", "Photography"],
                    "itinerary[listingId]": manaliListing._id.toString()
                });

            expect(genRes.status).toBe(302);
            expect(genRes.headers.location).toMatch(/^\/itineraries\/generation\//);

            const generationJobId = genRes.headers.location.split("/").pop();
            let generationJob = null;
            for (let attempt = 0; attempt < 50; attempt += 1) {
                generationJob = await ItineraryGenerationJob.findById(generationJobId);
                if (generationJob && generationJob.status === "completed") break;
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(generationJob.status).toBe("completed");
            const photoStage = generationJob.stages.find(({ key }) => key === "image_enrichment");
            expect(photoStage.status).toBe("completed");
            expect(photoStage.message).toContain("labeled alternatives");

            expect(global.fetch).toHaveBeenCalledTimes(1);
            const [, options] = global.fetch.mock.calls[0];
            expect(options.headers["X-Service-Secret"]).toBe("test-planner-secret");
            expect(options.headers["X-Progress-Callback-URL"]).toBe("http://localhost:8080/internal/itinerary-progress");
            expect(options.headers["X-Progress-Job-Id"]).toMatch(/^[a-f0-9]{24}$/);
            expect(JSON.parse(options.body)).toMatchObject({
                countMode: "total",
                totalPlaces: 1,
                pace: "auto",
                dailyBudget: 3000,
                foodPreference: "Vegetarian",
                startingArea: "Old Manali"
            });

            const saved = await TripItinerary.findOne({ user: travellerUser._id });
            expect(saved).toBeTruthy();
            expect(saved.sourceProvider).toBe("groq");
            expect(saved.agentTrace[0].source).toBe("groq");
            expect(saved.dayPlans[0].foodRecommendations[0].dish).toBe("Siddu");
            expect(saved.dayPlans[0].shoppingRecommendations[0].item).toBe("Woolen craft");
            expect(saved.dayPlans[0].photoSpots[0].name).toBe("Old Manali");
            expect(saved.dayPlans[0].stops[0].coordinates).toBeNull();
            expect(saved.dayPlans[0].stops[0].foods[0].name).toBe("Siddu");
            expect(saved.dayPlans[0].meals[0].mealPeriod).toBe("breakfast");
            expect(saved.dayPlans[0].estimatedCostRange.highInr).toBe(200);
            expect(saved.dayPlans[0].stops[0].localFavorites[0].name).toBe("Local craft");
            expect(saved.dayPlans[0].stops[0].imageUrl).toBe("/images/itinerary/scenery.jpg");
            expect(saved.dayPlans[0].stops[0].foods[0].imageUrl).toBe("/images/itinerary/food.jpg");
            expect(saved.dayPlans[0].stops[0].localFavorites[0].imageUrl).toBe("/images/itinerary/shopping.jpg");
            expect(saved.warnings).not.toContain("4 image(s) use the local placeholder.");
            expect(saved.foodPreference).toBe("Vegetarian");
            expect(saved.startingArea).toBe("Old Manali");
            expect(saved.weatherStatus).toBe("unavailable");
            expect(saved.itineraryCheck.duplicatePlaceCount).toBe(0);
            expect(saved.agentTrace[0].durationMs).toBe(16);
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
            if (originalProgressCallbackUrl === undefined) delete process.env.PLANNER_PROGRESS_CALLBACK_URL;
            else process.env.PLANNER_PROGRESS_CALLBACK_URL = originalProgressCallbackUrl;
        }
    });

    test("owners can view details, swap a same-day optional stop, list, and delete itineraries", async () => {
        const saved = await TripItinerary.create({
            user: travellerUser._id,
            destination: "Manali, India",
            days: 2,
            dayPlans: [
                {
                    dayNumber: 1,
                    theme: "Heritage",
                    availableTimeMins: 300,
                    estimatedDistanceKm: 8,
                    estimatedTravelMins: 25,
                    estimatedCostRange: { lowInr: 100, highInr: 300 },
                    stops: [
                        {
                            order: 1,
                            name: "Hadimba Temple",
                            durationMins: 90,
                            arrivalTime: "09:00",
                            endTime: "10:30",
                            imageUrl: "/images/itinerary-placeholder.svg",
                            directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Hadimba",
                            foods: [{
                                type: "food",
                                name: "Siddu",
                                description: "Try a local steamed bread.",
                                locationName: "Old Manali",
                                directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Siddu"
                            }]
                        },
                        {
                            order: 2,
                            name: "Sarnath Museum",
                            category: "Museum",
                            durationMins: 60,
                            optional: true,
                            imageUrl: "/images/itinerary-placeholder.svg",
                            directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Sarnath"
                        }
                    ]
                },
                {
                    dayNumber: 2,
                    theme: "Mountain views",
                    estimatedDistanceKm: 12,
                    estimatedTravelMins: 35,
                    stops: [{
                        order: 1,
                        name: "Solang Valley",
                        imageUrl: "/images/itinerary-placeholder.svg",
                        directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=Solang"
                    }]
                }
            ]
        });

        const response = await request(app)
            .get(`/itineraries/${saved._id}`)
            .set("Cookie", travellerCookie);
        expect(response.status).toBe(200);
        expect(response.text).toContain("Day 1: Heritage");
        expect(response.text).toContain("Day 2: Mountain views");
        expect(response.text).toContain("Hadimba Temple");
        expect(response.text).toContain("Solang Valley");
        expect(response.text).toContain("View details");
        expect(response.text).not.toContain("Nearby food");
        expect(response.text).not.toContain('id="dayTabs"');

        const placeUrl = `/itineraries/${saved._id}/days/1/stops/1`;
        const placePage = await request(app)
            .get(placeUrl)
            .set("Cookie", travellerCookie);
        expect(placePage.status).toBe(200);
        expect(placePage.text).toContain("Hadimba Temple");
        expect(placePage.text).not.toContain("Swap with an optional place");
        expect(placePage.text).toContain("Go to another day or place");
        expect(placePage.text).toContain("Sarnath Museum");
        expect(placePage.text).toContain("Siddu");

        const otherPlacePage = await request(app)
            .get(placeUrl)
            .set("Cookie", otherCookie);
        expect(otherPlacePage.status).toBe(404);

        const unauthorizedSwap = await request(app)
            .post(`${placeUrl}/swap`)
            .set("Cookie", otherCookie)
            .type("form")
            .send({ "swap[replacementOrder]": 2 });
        expect(unauthorizedSwap.status).toBe(404);

        const swapResponse = await request(app)
            .post(`${placeUrl}/swap`)
            .set("Cookie", travellerCookie)
            .type("form")
            .send({ "swap[replacementOrder]": 2 });
        expect(swapResponse.status).toBe(302);

        const updated = await TripItinerary.findById(saved._id);
        expect(updated.dayPlans[0].stops.find((stop) => stop.order === 1).name).toBe("Sarnath Museum");
        expect(updated.dayPlans[0].stops.find((stop) => stop.order === 2)).toMatchObject({
            name: "Hadimba Temple",
            optional: true
        });
        expect(updated.dayPlans[0].estimatedDistanceKm).toBe(0);
        expect(updated.dayPlans[1].stops[0].name).toBe("Solang Valley");
        expect(updated.dayPlans[1].estimatedDistanceKm).toBe(12);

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

    test("Planner page includes a Saved itineraries button linking to /itineraries with user saved count", async () => {
        const emptyRes = await request(app)
            .get("/itineraries/new")
            .set("Cookie", travellerCookie);

        expect(emptyRes.status).toBe(200);
        expect(emptyRes.text).toContain('href="/itineraries"');
        expect(emptyRes.text).toContain("Saved itineraries");
        expect(emptyRes.text).not.toContain("wl-planner-saved-btn__count");

        await TripItinerary.create({
            user: travellerUser._id,
            destination: "Manali, India",
            days: 2,
            dailyStartTime: "09:00",
            dailyHours: 8,
            pace: "balanced",
            travelMode: "driving",
            dayPlans: []
        });

        const withSavedRes = await request(app)
            .get("/itineraries/new")
            .set("Cookie", travellerCookie);

        expect(withSavedRes.status).toBe(200);
        expect(withSavedRes.text).toContain('href="/itineraries"');
        expect(withSavedRes.text).toContain('class="wl-planner-saved-btn__count"');
        expect(withSavedRes.text).toContain('aria-label="1 saved">1</span>');
    });
});
