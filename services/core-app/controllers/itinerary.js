const crypto = require("crypto");
const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const TripItinerary = require("../models/itinerary");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const ExpressError = require("../utils/ExpressError");
const plannerClient = require("../services/plannerClient");
const { fillItineraryPhotos } = require("../services/itineraryPhotos");
const { enrichItineraryOnlineImages, findOnlineImage, normalizeImageKey } = require("../services/onlineImageLookup");
const { swapScheduledStopWithOptional } = require("../services/itineraryDaySwap");
const {
    JOB_RETENTION_MS,
    claimGenerationJob,
    closeExhaustedGenerationJobs,
    markGenerationJobFailed,
    serializeGenerationJob,
    updateGenerationProgress
} = require("../services/itineraryGenerationJobs");
const logger = require("../config/logger");

const ITINERARY_INTERESTS = [
    "Nature", "Adventure", "Heritage", "Culture",
    "Food", "Photography", "Shopping", "Wellness"
];


const CATEGORY_INTEREST_MAP = {
    Mountains: ["Nature", "Adventure", "Photography"],
    Camping: ["Nature", "Adventure", "Photography"],
    Farms: ["Nature", "Wellness", "Food"],
    Arctic: ["Nature", "Adventure", "Photography"],
    "Off-the-grid": ["Nature", "Wellness", "Adventure"],
    Caves: ["Adventure", "Heritage", "Photography"],
    Castles: ["Heritage", "Culture", "Photography"],
    "Iconic Cities": ["Culture", "Food", "Shopping"],
    Rooms: ["Culture", "Food", "Shopping"],
    "Creative spaces": ["Culture", "Photography", "Food"],
    "Amazing Pools": ["Wellness", "Food", "Photography"],
    Mansions: ["Heritage", "Wellness", "Food"],
    Houseboats: ["Nature", "Wellness", "Food"],
    Yurts: ["Nature", "Wellness", "Adventure"],
    "Casas particulares": ["Culture", "Food", "Heritage"],
    New: ["Nature", "Culture", "Food"],
    Play: ["Adventure", "Food", "Shopping"]
};

const KEYWORD_INTEREST_RULES = [
    { interest: "Nature", regex: /\b(nature|mountain|hill|valley|lake|river|forest|beach|coast|island|garden|park|waterfall|pine)\b/i },
    { interest: "Adventure", regex: /\b(trek|hike|ski|kayak|rafting|paragliding|camp|surf|safari|trail|climb|adventure)\b/i },
    { interest: "Heritage", regex: /\b(fort|palace|castle|monument|historic|heritage|ancient|temple|museum|ruin|colonial)\b/i },
    { interest: "Culture", regex: /\b(art|culture|local|village|traditional|bazaar|old town|quarter|music|festival)\b/i },
    { interest: "Food", regex: /\b(food|cafe|dining|kitchen|breakfast|cuisine|restaurant|bakery|street food|culinary|wine)\b/i },
    { interest: "Photography", regex: /\b(view|sunset|sunrise|scenic|panoram|photo|lookout|balcony|terrace|skyline)\b/i },
    { interest: "Shopping", regex: /\b(market|shop|mall|craft|boutique|souvenir|textile|handicraft)\b/i },
    { interest: "Wellness", regex: /\b(spa|wellness|pool|yoga|hot spring|retreat|relax|jacuzzi|quiet|calm|peaceful)\b/i }
];

function getItineraryDocument(job, plan) {
    return {
        user: job.user,
        booking: job.booking,
        listing: job.listing,
        destination: plan.destination,
        startCoordinates: plan.startCoordinates,
        days: plan.days,
        dailyStartTime: plan.dailyStartTime,
        dailyHours: plan.dailyHours,
        pace: plan.pace,
        paceSelection: plan.paceSelection,
        travelMode: plan.travelMode,
        interests: plan.interests,
        countMode: plan.countMode,
        placesPerDay: plan.placesPerDay,
        totalPlaces: plan.totalPlaces,
        startDate: plan.startDate,
        dailyBudget: plan.dailyBudget,
        foodPreference: plan.foodPreference,
        startingArea: plan.startingArea,
        weatherStatus: plan.weatherStatus,
        itineraryCheck: plan.itineraryCheck,
        agentTrace: plan.agentTrace,
        orchestrationMeta: plan.orchestrationMeta || null,
        sourceProvider: plan.sourceProvider,
        generatedContentNotice: plan.generatedContentNotice,
        warnings: plan.warnings,
        totalDistanceKm: plan.totalDistanceKm,
        totalTravelMins: plan.totalTravelMins,
        averageVisitMins: plan.averageVisitMins || 0,
        dayPlans: plan.dayPlans
    };
}

function validatePlannerResult(job, plan) {
    const expectedDays = Number(job.plannerRequest.days);
    if (!plan || typeof plan !== "object" || !Array.isArray(plan.dayPlans) ||
        plan.days !== expectedDays || plan.dayPlans.length !== expectedDays ||
        plan.dayPlans.some((day, index) => day.dayNumber !== index + 1 || !Array.isArray(day.stops) || day.stops.length === 0)) {
        throw new Error("Planner returned an incomplete itinerary.");
    }

    const research = plan.orchestrationMeta?.researchTasks;
    if (research && (
        research.failedPlaces > 0 || research.runningPlaces > 0 || research.pendingPlaces > 0 ||
        research.completedPlaces !== research.totalPlaces
    )) {
        throw new Error("Planner returned before all place research tasks completed.");
    }
}

function isValidPlannerProgressSecret(receivedSecret) {
    const expectedSecret = process.env.PLANNER_SERVICE_SECRET;
    if (!expectedSecret || typeof receivedSecret !== "string") {
        return false;
    }

    const expected = Buffer.from(expectedSecret);
    const received = Buffer.from(receivedSecret);
    return expected.length === received.length && crypto.timingSafeEqual(expected, received);
}

async function applyPlannerTraceFallback(job, plan) {
    const traces = new Map((plan.agentTrace || []).map((trace) => [trace.stage, trace]));
    const progressStages = [
        {
            key: "place_meal_recommendations",
            traces: ["attraction_recommendations", "meal_recommendations"],
            progressPercent: 40,
            title: "Place and meal suggestions are ready."
        },
        {
            key: "map_route_estimates",
            traces: ["map_and_route_estimates"],
            progressPercent: 65,
            title: "Route estimates are ready."
        },
        {
            key: "image_enrichment",
            traces: ["image_enrichment"],
            progressPercent: 80,
            title: "Place and recommendation images are ready."
        },
        {
            key: "schedule_and_estimate_costs",
            traces: ["schedule_and_itinerary_checks", "daily_cost_estimates"],
            progressPercent: 94,
            title: "The itinerary schedule and cost estimates are ready."
        }
    ];

    for (const stage of progressStages) {
        const stageTraces = stage.traces.map((key) => traces.get(key)).filter(Boolean);
        if (stageTraces.length === 0) {
            continue;
        }
        const status = stageTraces.some((trace) => trace.status === "partial")
            ? "partial"
            : stageTraces.every((trace) => trace.status === "unavailable")
                ? "unavailable"
                : "completed";
        const durationMs = stageTraces.reduce((total, trace) => total + trace.durationMs, 0);
        await updateGenerationProgress(job._id, {
            stage: stage.key,
            status,
            progressPercent: stage.progressPercent,
            message: stageTraces.length === 1 ? stageTraces[0].message || stage.title : stage.title,
            durationMs
        }, job.attemptId);
    }
}

async function processGenerationJob(requestedJobId) {
    const claimed = await claimGenerationJob(requestedJobId);
    if (!claimed) return;
    const jobId = claimed._id.toString();
    const attemptId = claimed.attemptId;
    const activeAttempt = { _id: jobId, attemptId, status: "running" };
    let job = claimed;
    try {

        await updateGenerationProgress(jobId, {
            stage: "request_validation",
            status: "completed",
            progressPercent: 5,
            message: "Trip details passed server validation.",
            orchestration: {
                phaseLabel: "Processing trip requirements",
                activeAgents: [{
                    id: "requirement_agent",
                    name: "Requirement Processing Agent",
                    detail: "Validated trip parameters and constraints",
                    status: "completed"
                }]
            }
        }, attemptId);
        await updateGenerationProgress(jobId, {
            stage: "place_meal_recommendations",
            status: "running",
            progressPercent: 12,
            message: "Requesting destination and meal recommendations.",
            orchestration: {
                phaseLabel: "Discovering places & meals",
                activeAgents: [
                    {
                        id: "discovery_agent",
                        name: "Destination Discovery Agent",
                        detail: `Discovering places in ${job.plannerRequest.destination}`,
                        status: "running"
                    },
                    {
                        id: "meals_agent",
                        name: "Meals Recommendation Agent",
                        detail: `Planning ${job.plannerRequest.days * 3} daily meal ideas`,
                        status: "running"
                    }
                ]
            }
        }, attemptId);

        const plannerResult = await plannerClient.generate(job.plannerRequest, { jobId, attemptId });
        if (plannerResult.status !== 200) {
            logger.warn(`Planner service returned HTTP ${plannerResult.status}: ${plannerResult.error}`);
            job = await ItineraryGenerationJob.findOne(activeAttempt);
            if (job) {
                await markGenerationJobFailed(job, plannerResult.error);
            }
            return;
        }

        job = await ItineraryGenerationJob.findOne(activeAttempt);
        if (!job) return;
        validatePlannerResult(job, plannerResult.plan);
        fillItineraryPhotos(plannerResult.plan);
        await enrichItineraryOnlineImages(plannerResult.plan, { maxLookups: 12, timeoutMs: 4500 });
        await applyPlannerTraceFallback(job, plannerResult.plan);
        await updateGenerationProgress(jobId, {
            stage: "saving_itinerary",
            status: "running",
            progressPercent: 96,
            message: "Saving your completed itinerary.",
            orchestration: {
                phaseLabel: "Saving itinerary",
                activeAgents: [{
                    id: "persistence_agent",
                    name: "Itinerary Storage",
                    detail: "Saving schedule, routes, and photos to your account",
                    status: "running"
                }]
            }
        }, attemptId);

        await mongoose.connection.transaction(async (session) => {
            const current = await ItineraryGenerationJob.findOne({ ...activeAttempt, leaseUntil: { $gt: new Date() } }).session(session);
            if (!current) return;
            const unfinishedStage = current.stages.find((stage) =>
                stage.key !== "saving_itinerary" &&
                !["completed", "partial", "unavailable"].includes(stage.status)
            );
            if (unfinishedStage) {
                throw new Error(`Planner stage ${unfinishedStage.key} did not reach a terminal state.`);
            }
            const [itinerary] = await TripItinerary.create([getItineraryDocument(current, plannerResult.plan)], { session });
            const savingStage = current.stages.find((stage) => stage.key === "saving_itinerary");
            const researchStage = current.stages.find((stage) => stage.key === "place_meal_recommendations");
            if (researchStage) {
                researchStage.set({
                    status: "completed",
                    progressPercent: 100,
                    message: "All selected places were researched successfully.",
                    updatedAt: new Date()
                });
            }
            savingStage.set({
                status: "completed",
                progressPercent: 100,
                message: "Your itinerary is ready.",
                updatedAt: new Date()
            });
            current.set({
                status: "completed",
                progressPercent: 100,
                itinerary: itinerary._id,
                errorMessage: "",
                leaseUntil: null,
                orchestration: {
                    ...(current.orchestration || {}),
                    ...(plannerResult.plan.orchestrationMeta?.researchTasks || {}),
                    phaseLabel: "Itinerary ready",
                    activeAgents: [{
                        id: "persistence_agent",
                        name: "Itinerary Storage",
                        detail: "All agents completed and itinerary saved",
                        status: "completed"
                    }]
                },
                expiresAt: new Date(Date.now() + JOB_RETENTION_MS)
            });
            await current.save({ session });
        });
    } catch (error) {
        if (error.statusCode === 409) return;
        logger.error(`Itinerary generation job ${jobId} failed: ${error.message}`);
        const current = await ItineraryGenerationJob.findOne(activeAttempt);
        if (current && current.leaseUntil > new Date()) {
            await markGenerationJobFailed(current, "We couldn't finish building your itinerary. Please try again.");
        }
    }
}

let runningWorkers = 0;
function kickGenerationWorker(jobId) {
    if (runningWorkers >= 2) return;
    runningWorkers++;
    processGenerationJob(jobId)
        .catch((error) => logger.error(`Itinerary generation worker failed: ${error.message}`))
        .finally(() => { runningWorkers--; });
}

module.exports.startGenerationWorker = () => {
    const interval = setInterval(() => {
        kickGenerationWorker();
        closeExhaustedGenerationJobs().catch((error) => logger.error(`Itinerary recovery failed: ${error.message}`));
    }, 5000);
    kickGenerationWorker();
    return interval;
};

async function findOwnedGenerationJob(req) {
    if (!mongoose.isValidObjectId(req.params.jobId)) return null;
    return ItineraryGenerationJob.findOne({ _id: req.params.jobId, user: req.user._id });
}

function deriveStayDays({ booking, listing, queryDays }) {
    if (booking && booking.checkIn && booking.checkOut) {
        const diff = Math.ceil((new Date(booking.checkOut) - new Date(booking.checkIn)) / (1000 * 60 * 60 * 24));
        return Math.max(1, Math.min(7, diff || 1));
    }

    const parsedQueryDays = Number(queryDays);
    if (Number.isInteger(parsedQueryDays) && parsedQueryDays >= 1 && parsedQueryDays <= 7) {
        return parsedQueryDays;
    }

    const titleText = `${listing?.title || ""} ${listing?.description || ""}`;
    const explicitDayMatch = /\b(\d{1,2})\s*[- ]?(?:day|days|night|nights)\b/i.exec(titleText);
    if (explicitDayMatch) {
        const val = Number(explicitDayMatch[1]);
        if (val >= 1 && val <= 7) return val;
    }
    if (/\bweekend\b/i.test(titleText)) return 2;
    if (/\bweek\b/i.test(titleText)) return 7;
    if (listing && ["Farms", "Camping", "Rooms"].includes(listing.category)) return 2;
    if (listing && ["Mountains", "Iconic Cities", "Houseboats"].includes(listing.category)) return 3;
    return 2;
}

function deriveInterests({ listing, booking, user }) {
    const picked = new Set();

    const profileInterests = user?.travelProfile?.interests || [];
    profileInterests.forEach((item) => {
        const matched = ITINERARY_INTERESTS.find((i) => i.toLowerCase() === String(item).trim().toLowerCase());
        if (matched) picked.add(matched);
    });

    if (listing && listing.category && CATEGORY_INTEREST_MAP[listing.category]) {
        CATEGORY_INTEREST_MAP[listing.category].forEach((i) => picked.add(i));
    }

    const combinedText = [
        listing?.title || "",
        listing?.description || "",
        listing?.location || "",
        Array.isArray(listing?.amenities) ? listing.amenities.join(" ") : "",
        booking?.specialRequests || ""
    ].join(" ");

    KEYWORD_INTEREST_RULES.forEach((rule) => {
        if (rule.regex.test(combinedText)) {
            picked.add(rule.interest);
        }
    });

    if (picked.size === 0) {
        return [];
    }
    return [...picked].slice(0, 5);
}

function deriveScheduleAndPace({ listing, user }) {
    const travelStyle = user?.travelProfile?.travelStyle || "";
    const sleepSchedule = user?.travelProfile?.sleepSchedule || "";

    let pace = "balanced";
    let dailyHours = 8;

    if (travelStyle === "relaxed" || travelStyle === "luxury") {
        pace = "relaxed";
        dailyHours = 6;
    } else if (travelStyle === "adventure") {
        pace = "packed";
        dailyHours = 10;
    } else if (listing && ["Wellness", "Farms", "Houseboats", "Amazing Pools", "Mansions", "Casas particulares"].includes(listing.category)) {
        pace = "relaxed";
        dailyHours = 6;
    } else if (listing && ["Camping", "Mountains"].includes(listing.category)) {
        pace = "packed";
        dailyHours = 9;
    }

    let dailyStartTime = "09:00";
    if (sleepSchedule === "early_bird") {
        dailyStartTime = "07:30";
    } else if (sleepSchedule === "night_owl") {
        dailyStartTime = "10:30";
    } else if (pace === "packed") {
        dailyStartTime = "08:00";
    } else if (pace === "relaxed") {
        dailyStartTime = "09:30";
    }

    let travelMode = "driving";
    const amenities = Array.isArray(listing?.amenities) ? listing.amenities : [];
    if (listing && ["Iconic Cities", "Rooms", "Creative spaces"].includes(listing.category) && !amenities.includes("Free Parking")) {
        travelMode = "transit";
    }

    return { pace, dailyHours, dailyStartTime, travelMode };
}

function buildPlannerPrefill({ booking = null, listing = null, user = null, queryDays = null }) {
    const activeListing = (booking && booking.listing) ? booking.listing : listing;
    const days = deriveStayDays({ booking, listing: activeListing, queryDays });
    const interests = deriveInterests({ listing: activeListing, booking, user });
    const { pace, dailyHours, dailyStartTime, travelMode } = deriveScheduleAndPace({ listing: activeListing, user });

    const destination = activeListing
        ? [activeListing.location, activeListing.country].filter(Boolean).join(", ")
        : "";

    let autoFillSummary = "";
    if (booking && activeListing) {
        autoFillSummary = `Auto-filled from your booked stay "${activeListing.title}" (${days} day${days === 1 ? "" : "s"}, ${booking.guests || 1} guest${(booking.guests || 1) === 1 ? "" : "s"})`;
    } else if (activeListing) {
        autoFillSummary = `Auto-filled from stay "${activeListing.title}" (${destination})`;
    }

    return {
        destination,
        days,
        dailyStartTime,
        dailyHours,
        pace,
        travelMode,
        interests,
        countMode: "auto",
        placesPerDay: "",
        totalPlaces: "",
        startDate: booking && booking.checkIn
            ? new Date(booking.checkIn).toISOString().slice(0, 10)
            : "",
        dailyBudget: "",
        foodPreference: "",
        startingArea: activeListing ? activeListing.location : "",
        bookingId: booking ? booking._id.toString() : "",
        listingId: activeListing ? activeListing._id.toString() : "",
        stayTitle: activeListing ? activeListing.title : "",
        autoFillSummary
    };
}

module.exports.renderPlanner = async (req, res) => {
    const { bookingId = "", listingId = "", days: queryDays = "", destination: queryDestination = "", editId = "" } = req.query;
    let matchedBooking = null;
    let matchedListing = null;

    if (bookingId) {
        const booking = await Booking.findById(bookingId).populate("listing");
        if (booking && booking.guest && booking.guest.equals(req.user._id) && booking.listing) {
            matchedBooking = booking;
            matchedListing = booking.listing;
        }
    } else if (listingId) {
        matchedListing = await Listing.findById(listingId);
        if (matchedListing && !queryDays) {
            const activeBooking = await Booking.findOne({
                listing: matchedListing._id,
                guest: req.user._id,
                status: { $in: ["confirmed", "pending"] }
            }).populate("listing").sort({ checkIn: 1 });
            if (activeBooking) {
                matchedBooking = activeBooking;
            }
        }
    }

    let prefill = buildPlannerPrefill({
        booking: matchedBooking,
        listing: matchedListing,
        user: req.user,
        queryDays
    });
    if (!prefill.destination && typeof queryDestination === "string" && queryDestination.trim()) {
        prefill.destination = queryDestination.trim().slice(0, 150);
    }
    if (editId && mongoose.isValidObjectId(editId)) {
        const existing = await TripItinerary.findOne({ _id: editId, user: req.user._id }).lean();
        if (existing) {
            prefill = {
                ...prefill,
                destination: existing.destination,
                days: existing.days,
                dailyStartTime: existing.dailyStartTime,
                dailyHours: existing.dailyHours,
                pace: existing.paceSelection || existing.pace,
                travelMode: existing.travelMode,
                interests: existing.interests || [],
                countMode: existing.countMode || "auto",
                placesPerDay: existing.placesPerDay || "",
                totalPlaces: existing.totalPlaces || "",
                startDate: existing.startDate ? new Date(existing.startDate).toISOString().slice(0, 10) : "",
                dailyBudget: existing.dailyBudget ?? "",
                foodPreference: existing.foodPreference || "",
                startingArea: existing.startingArea || "",
                autoFillSummary: "Trip details loaded from your saved itinerary. Changes will create a new saved version."
            };
        }
    }

    const savedCount = await TripItinerary.countDocuments({ user: req.user._id });

    res.render("itineraries/new.ejs", {
        prefill,
        interestsList: ITINERARY_INTERESTS,
        savedCount,
        title: "AI Trip Itinerary Planner"
    });
};

module.exports.generateItinerary = async (req, res) => {
    const payload = req.body.itinerary || {};
    const interestsRaw = payload.interests;
    const interests = Array.isArray(interestsRaw)
        ? interestsRaw.filter(Boolean)
        : (typeof interestsRaw === "string" && interestsRaw.trim() ? [interestsRaw.trim()] : []);

    let matchedBooking = null;
    let matchedListing = null;
    if (payload.bookingId) {
        matchedBooking = await Booking.findById(payload.bookingId).populate("listing");
        if (!matchedBooking || !matchedBooking.guest || !matchedBooking.guest.equals(req.user._id) || !matchedBooking.listing) {
            throw new ExpressError(403, "You cannot attach this itinerary to that booking.");
        }
        matchedListing = matchedBooking.listing;
    } else if (payload.listingId) {
        matchedListing = await Listing.findById(payload.listingId);
        if (!matchedListing) {
            throw new ExpressError(404, "The selected stay could not be found.");
        }
    }

    const plannerRequest = {
        destination: payload.destination,
        days: Number(payload.days),
        hoursPerDay: Number(payload.dailyHours || 8),
        countMode: payload.countMode || "auto",
        dailyStartTime: payload.dailyStartTime || "09:00",
        pace: payload.pace || "auto",
        travelMode: payload.travelMode || "driving",
        startDate: payload.startDate || null,
        foodPreference: typeof payload.foodPreference === "string"
            ? payload.foodPreference.trim()
            : "",
        startingArea: typeof payload.startingArea === "string"
            ? payload.startingArea.trim()
            : "",
        dailyBudget: payload.dailyBudget === "" || payload.dailyBudget === undefined
            ? null
            : Number(payload.dailyBudget),
        interests
    };
    if (payload.countMode === "per_day") {
        plannerRequest.placesPerDay = Number(payload.placesPerDay);
    } else if (payload.countMode === "total") {
        plannerRequest.totalPlaces = Number(payload.totalPlaces);
    }

    const job = await ItineraryGenerationJob.create({
        user: req.user._id,
        booking: matchedBooking ? matchedBooking._id : null,
        listing: matchedListing ? matchedListing._id : null,
        plannerRequest
    });

    setImmediate(kickGenerationWorker, job._id.toString());
    return res.redirect(`/itineraries/generation/${job._id}`);
};

module.exports.showGenerationProgress = async (req, res) => {
    const job = await findOwnedGenerationJob(req);
    if (!job) {
        throw new ExpressError(404, "Itinerary generation job not found.");
    }
    const status = serializeGenerationJob(job);
    if (job.status === "completed" && status.itineraryUrl) {
        return res.redirect(status.itineraryUrl);
    }
    return res.render("itineraries/progress.ejs", {
        job: status,
        title: `Building your ${status.destination} itinerary`
    });
};

module.exports.getGenerationStatus = async (req, res) => {
    const job = await findOwnedGenerationJob(req);
    if (!job) {
        throw new ExpressError(404, "Itinerary generation job not found.");
    }
    res.set("Cache-Control", "no-store");
    return res.json(serializeGenerationJob(job));
};

module.exports.retryGeneration = async (req, res) => {
    const original = await findOwnedGenerationJob(req);
    if (!original) {
        throw new ExpressError(404, "Itinerary generation job not found.");
    }
    if (serializeGenerationJob(original).status !== "failed") {
        throw new ExpressError(409, "Only an unsuccessful itinerary generation can be retried.");
    }

    const retry = await ItineraryGenerationJob.create({
        user: original.user,
        booking: original.booking,
        listing: original.listing,
        plannerRequest: original.plannerRequest
    });
    setImmediate(kickGenerationWorker, retry._id.toString());
    return res.redirect(`/itineraries/generation/${retry._id}`);
};

module.exports.streamGenerationProgress = async (req, res) => {
    const firstJob = await findOwnedGenerationJob(req);
    if (!firstJob) {
        throw new ExpressError(404, "Itinerary generation job not found.");
    }

    res.status(200).set({
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
        "X-Accel-Buffering": "no"
    });
    res.flushHeaders();

    let lastPayload = "";
    let checking = false;
    const sendLatestStatus = async () => {
        if (checking || res.writableEnded) {
            return;
        }
        checking = true;
        try {
            const job = await findOwnedGenerationJob(req);
            if (!job) {
                res.write("event: error\ndata: {\"message\":\"Itinerary generation job not found.\"}\n\n");
                res.end();
                return;
            }
            const status = serializeGenerationJob(job);
            const payload = JSON.stringify(status);
            if (payload !== lastPayload) {
                res.write(`event: status\ndata: ${payload}\n\n`);
                if (typeof res.flush === "function") {
                    res.flush();
                }
                lastPayload = payload;
            }
            if (["completed", "failed"].includes(status.status)) {
                res.end();
            }
        } finally {
            checking = false;
        }
    };

    const pollTimer = setInterval(() => {
        sendLatestStatus().catch((error) => {
            logger.error(`Itinerary progress stream failed: ${error.message}`);
            res.end();
        });
    }, 1000);
    const heartbeatTimer = setInterval(() => {
        if (!res.writableEnded) {
            res.write(": keep-alive\n\n");
            if (typeof res.flush === "function") {
                res.flush();
            }
        }
    }, 15000);
    res.on("close", () => {
        clearInterval(pollTimer);
        clearInterval(heartbeatTimer);
    });

    await sendLatestStatus();
};

module.exports.receivePlannerProgress = async (req, res) => {
    if (!isValidPlannerProgressSecret(req.get("X-Service-Secret"))) {
        return res.status(process.env.PLANNER_SERVICE_SECRET ? 401 : 503)
            .json({ error: "Planner progress authentication failed." });
    }

    const { jobId, attemptId, ...progress } = req.body || {};
    if (typeof jobId !== "string" || !mongoose.isValidObjectId(jobId)) {
        throw new ExpressError(400, "A valid itinerary generation job id is required.");
    }
    await updateGenerationProgress(jobId, progress, attemptId);
    return res.status(202).json({ received: true });
};

module.exports.resolveCardImage = async (req, res) => {
    const query = String(req.query.q || "").trim();
    if (!query) {
        return res.status(400).json({ found: false, error: "Query parameter q is required" });
    }
    const rawExcludes = Array.isArray(req.query.exclude)
        ? req.query.exclude
        : String(req.query.exclude || "").split(",");
    const excludeUrls = new Set(
        rawExcludes
            .map((entry) => normalizeImageKey(entry))
            .filter(Boolean)
    );
    const result = await findOnlineImage({
        query,
        locationName: String(req.query.location || "").trim(),
        destination: String(req.query.destination || "").trim(),
        kind: String(req.query.kind || "").trim(),
        excludeUrls
    });
    if (!result || !result.imageUrl) {
        return res.json({ found: false });
    }
    return res.json({
        found: true,
        imageUrl: result.imageUrl,
        imageCredit: result.imageCredit || "Online source",
        imageCreditUrl: result.imageCreditUrl || result.imageUrl
    });
};

module.exports.listItineraries = async (req, res) => {
    const itineraries = await TripItinerary.find({ user: req.user._id })
        .sort({ createdAt: -1 })
        .select("-dayPlans")
        .limit(50)
        .populate("listing", "title location")
        .lean();
    res.render("itineraries/index.ejs", {
        itineraries,
        title: "Saved AI Itineraries"
    });
};

module.exports.showItinerary = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
        throw new ExpressError(404, "Itinerary not found.");
    }
    const itinerary = await TripItinerary.findById(req.params.id).populate("listing booking");
    if (!itinerary) {
        throw new ExpressError(404, "Itinerary not found.");
    }
    if (!itinerary.user.equals(req.user._id)) {
        req.flash("error", "You do not have permission to view this itinerary.");
        return res.redirect("/itineraries");
    }

    fillItineraryPhotos(itinerary);
    const enriched = await enrichItineraryOnlineImages(itinerary, { maxLookups: 12, timeoutMs: 4000 });
    if (enriched && typeof itinerary.save === "function" && process.env.NODE_ENV !== "test") {
        if (typeof itinerary.markModified === "function") itinerary.markModified("dayPlans");
        await itinerary.save().catch(() => {});
    }
    res.render("itineraries/show.ejs", {
        itinerary,
        includeMapbox: true,
        title: `${itinerary.destination} (${itinerary.days}-Day Itinerary)`
    });
};

async function findOwnedItineraryOr404(req) {
    if (!mongoose.isValidObjectId(req.params.id)) {
        throw new ExpressError(404, "Itinerary not found.");
    }
    const itinerary = await TripItinerary.findOne({
        _id: req.params.id,
        user: req.user._id
    });
    if (!itinerary) {
        throw new ExpressError(404, "Itinerary not found.");
    }
    return itinerary;
}

module.exports.showPlaceDetails = async (req, res) => {
    const itinerary = await findOwnedItineraryOr404(req);
    const dayNumber = Number(req.params.dayNumber);
    const order = Number(req.params.order);
    if (!Number.isInteger(dayNumber) || !Number.isInteger(order)) {
        throw new ExpressError(404, "Itinerary place not found.");
    }
    const day = itinerary.dayPlans.find((item) => item.dayNumber === dayNumber);
    const dayStops = day && Array.isArray(day.stops) ? day.stops : [];
    const stop = dayStops.find((item) => item.order === order);
    if (!day || !stop) {
        throw new ExpressError(404, "Itinerary place not found.");
    }

    fillItineraryPhotos(itinerary);
    const enriched = await enrichItineraryOnlineImages(itinerary, { targetStop: stop, maxLookups: 18, timeoutMs: 4500 });
    if (enriched && typeof itinerary.save === "function" && process.env.NODE_ENV !== "test") {
        if (typeof itinerary.markModified === "function") itinerary.markModified("dayPlans");
        await itinerary.save().catch(() => {});
    }
    res.render("itineraries/place.ejs", {
        itinerary,
        day,
        stop,
        title: `${stop.name} · Day ${day.dayNumber}`
    });
};

module.exports.swapDayStop = async (req, res) => {
    const itinerary = await findOwnedItineraryOr404(req);
    const dayNumber = Number(req.params.dayNumber);
    const stopOrder = Number(req.params.order);
    const replacementOrder = Number(req.body.swap.replacementOrder);
    if (![dayNumber, stopOrder, replacementOrder].every(Number.isInteger)) {
        throw new ExpressError(400, "Choose valid places to swap.");
    }

    const result = swapScheduledStopWithOptional(itinerary, {
        dayNumber,
        stopOrder,
        replacementOrder
    });
    if (!result.ok) {
        req.flash("error", result.message);
        return res.redirect(`/itineraries/${itinerary._id}/days/${dayNumber}/stops/${stopOrder}`);
    }

    await itinerary.save();
    req.flash("success", result.message);
    res.redirect(`/itineraries/${itinerary._id}#day-${dayNumber}`);
};

module.exports.deleteItinerary = async (req, res) => {
    const itinerary = await TripItinerary.findById(req.params.id);
    if (!itinerary) {
        req.flash("error", "Itinerary not found.");
        return res.redirect("/itineraries");
    }
    if (!itinerary.user.equals(req.user._id)) {
        req.flash("error", "You do not have permission to delete this itinerary.");
        return res.redirect("/itineraries");
    }
    await TripItinerary.findByIdAndDelete(itinerary._id);
    req.flash("success", "Itinerary deleted.");
    res.redirect("/itineraries");
};

module.exports.clearAllItineraries = async (req, res) => {
    try {
        const [itineraryResult, jobResult] = await Promise.all([
            TripItinerary.deleteMany({}),
            ItineraryGenerationJob.deleteMany({})
        ]);
        const totalRemoved = itineraryResult.deletedCount + jobResult.deletedCount;
        logger.info(`Cleared all trip planner data (${itineraryResult.deletedCount} itineraries, ${jobResult.deletedCount} jobs deleted)`);
        req.flash("success", `All trip planner data has been cleared (${totalRemoved} record(s) removed).`);
    } catch (err) {
        logger.error("Failed to clear trip planner data: " + err.message);
        req.flash("error", "Unable to clear trip planner data. Please try again.");
    }
    return res.redirect("/itineraries");
};
