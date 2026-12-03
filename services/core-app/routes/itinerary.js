const express = require("express");
const rateLimit = require("express-rate-limit");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const {
    isLoggedIn,
    validateItineraryRequest,
    validateItineraryStopSwap
} = require("../middleware.js");
const itineraryController = require("../controllers/itinerary.js");

const itineraryLimiter = process.env.NODE_ENV === "test"
    ? (req, res, next) => next()
    : rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 15,
        handler: (req, res) => {
            req.flash("error", "Too many itinerary generation requests. Please wait a few minutes.");
            res.redirect("/itineraries/new");
        }
    });

router.get("/itineraries", isLoggedIn, wrapAsync(itineraryController.listItineraries));
router.get("/itineraries/new", isLoggedIn, wrapAsync(itineraryController.renderPlanner));
router.post("/itineraries/generate", isLoggedIn, itineraryLimiter, validateItineraryRequest, wrapAsync(itineraryController.generateItinerary));
router.get("/itineraries/generation/:jobId", isLoggedIn, wrapAsync(itineraryController.showGenerationProgress));
router.get("/itineraries/generation/:jobId/status", isLoggedIn, wrapAsync(itineraryController.getGenerationStatus));
router.get("/itineraries/generation/:jobId/events", isLoggedIn, wrapAsync(itineraryController.streamGenerationProgress));
router.get("/itineraries/resolve-image", isLoggedIn, wrapAsync(itineraryController.resolveCardImage));
router.get("/itineraries/:id", isLoggedIn, wrapAsync(itineraryController.showItinerary));
router.get("/itineraries/:id/days/:dayNumber/stops/:order", isLoggedIn, wrapAsync(itineraryController.showPlaceDetails));
router.post(
    "/itineraries/:id/days/:dayNumber/stops/:order/swap",
    isLoggedIn,
    validateItineraryStopSwap,
    wrapAsync(itineraryController.swapDayStop)
);
router.delete("/itineraries/:id", isLoggedIn, wrapAsync(itineraryController.deleteItinerary));
router.post("/internal/itinerary-progress", wrapAsync(itineraryController.receivePlannerProgress));

module.exports = router;
