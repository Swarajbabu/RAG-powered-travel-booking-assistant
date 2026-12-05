const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const generationStageDefinitions = [
    { key: "request_validation", title: "Checking trip details" },
    { key: "place_meal_recommendations", title: "Finding places and meals" },
    { key: "map_route_estimates", title: "Estimating routes" },
    { key: "image_enrichment", title: "Finding photos" },
    { key: "schedule_and_estimate_costs", title: "Building and checking your schedule" },
    { key: "saving_itinerary", title: "Saving your itinerary" }
];

const generationStageSchema = new Schema({
    key: { type: String, required: true },
    title: { type: String, required: true },
    status: {
        type: String,
        enum: ["pending", "running", "completed", "partial", "unavailable", "failed"],
        default: "pending"
    },
    progressPercent: { type: Number, min: 0, max: 100, default: 0 },
    message: { type: String, default: "" },
    durationMs: { type: Number, min: 0, default: null },
    updatedAt: { type: Date, default: null }
}, { _id: false });

const itineraryGenerationJobSchema = new Schema({
    user: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    booking: {
        type: Schema.Types.ObjectId,
        ref: "Booking",
        default: null
    },
    listing: {
        type: Schema.Types.ObjectId,
        ref: "Listing",
        default: null
    },
    plannerRequest: {
        type: Schema.Types.Mixed,
        required: true
    },
    status: {
        type: String,
        enum: ["queued", "running", "completed", "failed"],
        default: "queued",
        index: true
    },
    attemptId: { type: String, default: null },
    attempts: { type: Number, min: 0, default: 0 },
    leaseUntil: { type: Date, default: null },
    progressPercent: { type: Number, min: 0, max: 100, default: 0 },
    currentStage: { type: String, default: "request_validation" },
    orchestration: {
        type: Schema.Types.Mixed,
        default: () => ({
            phaseLabel: "Preparing multi-agent planner",
            totalPlaces: 0,
            completedPlaces: 0,
            runningPlaces: 0,
            pendingPlaces: 0,
            failedPlaces: 0,
            activePlaceNames: [],
            activeWorkers: [],
            activeAgents: [{
                id: "requirement_agent",
                name: "Requirement Processing Agent",
                detail: "Preparing trip profile and planner pipeline",
                status: "running"
            }],
            duplicateCorrections: 0,
            backtrackCount: 0
        })
    },
    stages: {
        type: [generationStageSchema],
        default: () => generationStageDefinitions.map((stage) => ({
            ...stage,
            status: "pending",
            progressPercent: 0,
            message: ""
        }))
    },
    itinerary: {
        type: Schema.Types.ObjectId,
        ref: "TripItinerary",
        default: null
    },
    errorMessage: { type: String, default: "", maxlength: 500 },
    expiresAt: { type: Date, default: null }
}, { timestamps: true, optimisticConcurrency: true });

itineraryGenerationJobSchema.index({ user: 1, createdAt: -1 });
itineraryGenerationJobSchema.index({ status: 1, leaseUntil: 1, createdAt: 1 });
itineraryGenerationJobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.ItineraryGenerationJob
    || mongoose.model("ItineraryGenerationJob", itineraryGenerationJobSchema);
