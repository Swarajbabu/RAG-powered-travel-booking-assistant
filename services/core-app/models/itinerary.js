const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const foodRecommendationSchema = new Schema({
    name: { type: String, required: true, trim: true },
    dish: { type: String, default: "" },
    description: { type: String, default: "" }
}, { _id: false });

const shoppingRecommendationSchema = new Schema({
    item: { type: String, required: true, trim: true },
    where: { type: String, default: "" },
    description: { type: String, default: "" }
}, { _id: false });

const photoSpotSchema = new Schema({
    name: { type: String, required: true, trim: true },
    tip: { type: String, default: "" },
    bestTimeOfDay: {
        type: String,
        enum: ["morning", "afternoon", "evening", "any"],
        default: "any"
    }
}, { _id: false });

const costRangeSchema = new Schema({
    lowInr: { type: Number, required: true, min: 0 },
    highInr: {
        type: Number,
        required: true,
        min: 0,
        validate: {
            validator(value) {
                return value >= this.lowInr;
            },
            message: "Cost estimate highInr must be greater than or equal to lowInr."
        }
    },
    label: { type: String, default: "AI-generated estimate per person; not a verified price." }
}, { _id: false });

const recommendationItemSchema = new Schema({
    type: {
        type: String,
        enum: ["place", "food", "photo_spot", "shopping", "local_favorite", "meal", "activity"],
        required: true
    },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "" },
    locationName: { type: String, default: "" },
    coordinates: { type: [Number], default: null },
    coordinateSource: { type: String, default: null },
    imageUrl: { type: String, default: "/images/itinerary-placeholder.svg" },
    imageCredit: { type: String, default: "Wanderlust placeholder" },
    imageCreditUrl: { type: String, default: "" },
    directionsUrl: { type: String, default: "" },
    mealPeriod: {
        type: String,
        enum: ["breakfast", "lunch", "dinner"],
        default: null
    },
    estimatedCostRange: { type: costRangeSchema, default: null }
}, { _id: false });

const stopSchema = new Schema({
    order: { type: Number, required: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: "Sightseeing" },
    description: { type: String, default: "" },
    coordinates: {
        type: [Number],
        default: null
    },
    coordinateSource: { type: String, default: null },
    images: { type: [String], default: [] },
    bestTimeOfDay: {
        type: String,
        enum: ["morning", "afternoon", "evening", "any"],
        default: "any"
    },
    arrivalTime: { type: String, default: "" },
    endTime: { type: String, default: "" },
    durationMins: { type: Number, default: 90, min: 15, max: 480 },
    optional: { type: Boolean, default: false },
    distanceFromPrevKm: { type: Number, default: 0, min: 0 },
    travelMinsFromPrev: { type: Number, default: 0, min: 0 },
    tips: { type: String, default: "" },
    locationName: { type: String, default: "" },
    whyForYou: { type: String, default: "" },
    whatToCarry: { type: [String], default: [] },
    imageUrl: { type: String, default: "/images/itinerary-placeholder.svg" },
    imageCredit: { type: String, default: "Wanderlust placeholder" },
    imageCreditUrl: { type: String, default: "" },
    directionsUrl: { type: String, default: "" },
    estimatedCostRange: { type: costRangeSchema, default: null },
    foods: { type: [recommendationItemSchema], default: [] },
    photoSpots: { type: [recommendationItemSchema], default: [] },
    shoppingItems: { type: [recommendationItemSchema], default: [] },
    localFavorites: { type: [recommendationItemSchema], default: [] },
    activities: { type: [recommendationItemSchema], default: [] },
    extraCategories: {
        type: [{
            title: { type: String, default: "" },
            items: { type: [recommendationItemSchema], default: [] }
        }],
        default: []
    },
    placeId: { type: String, default: "" },
    researchTaskId: { type: String, default: "" },
    researchStatus: { type: String, default: "" },
    address: { type: String, default: "" },
    openingHours: { type: String, default: "" },
    facilities: { type: [String], default: [] },
    nearbyAttractions: { type: [String], default: [] }
}, { _id: false });

const dayPlanSchema = new Schema({
    dayNumber: { type: Number, required: true },
    dateLabel: { type: String, default: "" },
    theme: { type: String, default: "" },
    pace: { type: String, enum: ["relaxed", "balanced", "packed"], default: "relaxed" },
    visitTimeMins: { type: Number, default: 0, min: 0 },
    transitionBufferMins: { type: Number, default: 0, min: 0 },
    plannedTimeMins: { type: Number, default: 0, min: 0 },
    availableTimeMins: { type: Number, default: 0, min: 0 },
    averageVisitMins: { type: Number, default: 0, min: 0 },
    workloadPercent: { type: Number, default: 0, min: 0 },
    estimatedDistanceKm: { type: Number, default: 0 },
    estimatedTravelMins: { type: Number, default: 0 },
    estimatedCostRange: { type: costRangeSchema, default: null },
    costEstimateBasis: { type: String, default: "" },
    meals: { type: [recommendationItemSchema], default: [] },
    warnings: { type: [String], default: [] },
    stops: [stopSchema],
    foodRecommendations: { type: [foodRecommendationSchema], default: [] },
    shoppingRecommendations: { type: [shoppingRecommendationSchema], default: [] },
    photoSpots: { type: [photoSpotSchema], default: [] }
}, { _id: false });

const itinerarySchema = new Schema({
    user: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true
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
    destination: {
        type: String,
        required: true,
        trim: true,
        maxlength: 150
    },
    startCoordinates: {
        type: [Number],
        default: null
    },
    days: {
        type: Number,
        required: true,
        min: 1,
        max: 7
    },
    dailyStartTime: {
        type: String,
        default: "09:00"
    },
    dailyHours: {
        type: Number,
        default: 8,
        min: 3,
        max: 14
    },
    pace: {
        type: String,
        enum: ["relaxed", "balanced", "packed"],
        default: "balanced"
    },
    paceSelection: {
        type: String,
        enum: ["auto", "relaxed", "balanced", "packed"],
        default: "balanced"
    },
    travelMode: {
        type: String,
        enum: ["driving", "walking", "transit"],
        default: "driving"
    },
    interests: {
        type: [String],
        default: []
    },
    countMode: {
        type: String,
        enum: ["auto", "per_day", "total"],
        default: "auto"
    },
    placesPerDay: {
        type: Number,
        min: 2,
        max: 8,
        default: null
    },
    totalPlaces: {
        type: Number,
        min: 1,
        max: 56,
        default: null
    },
    startDate: {
        type: Date,
        default: null
    },
    dailyBudget: {
        type: Number,
        min: 0,
        default: null
    },
    foodPreference: {
        type: String,
        default: "",
        maxlength: 160
    },
    startingArea: {
        type: String,
        default: "",
        maxlength: 150
    },
    weatherStatus: {
        type: String,
        enum: ["unavailable", "not_checked", "checked"],
        default: "unavailable"
    },
    itineraryCheck: {
        status: { type: String, enum: ["passed", "warnings"] },
        uniquePlaceCount: { type: Number, min: 0 },
        duplicatePlaceCount: { type: Number, min: 0 },
        scheduledStopCount: { type: Number, min: 0 },
        optionalStopCount: { type: Number, min: 0 },
        expectedDayCount: { type: Number, min: 1, max: 7 },
        returnedDayCount: { type: Number, min: 0, max: 7 },
        allDaysWithinWindow: { type: Boolean },
        warnings: { type: [String], default: [] }
    },
    agentTrace: [{
        stage: { type: String, required: true },
        status: { type: String, enum: ["completed", "partial", "unavailable"], required: true },
        source: { type: String, enum: ["core", "groq", "gemini", "mapbox", "wikimedia_commons", "photo_providers", "orchestrator"], required: true },
        durationMs: { type: Number, min: 0, required: true },
        message: { type: String, required: true }
    }],
    orchestrationMeta: {
        type: Schema.Types.Mixed,
        default: null
    },
    generatedContentNotice: {
        type: String,
        default: ""
    },
    warnings: {
        type: [String],
        default: []
    },
    sourceProvider: {
        type: String,
        enum: ["groq", "gemini", "groq+gemini", "curated_fallback"],
        default: "curated_fallback"
    },
    totalDistanceKm: {
        type: Number,
        default: 0
    },
    totalTravelMins: {
        type: Number,
        default: 0
    },
    averageVisitMins: {
        type: Number,
        default: 0,
        min: 0
    },
    dayPlans: [dayPlanSchema],
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { timestamps: true });

itinerarySchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model("TripItinerary", itinerarySchema);
