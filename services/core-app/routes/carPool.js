const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const {
    isLoggedIn,
    isEmailVerified,
    validateCarPool,
    validateCarPoolJoin,
    validateCarPoolStatus,
    validateCarPoolMessage,
    validateCarPoolContact
} = require("../middleware.js");
const carPoolController = require("../controllers/carPool.js");

router.get("/car-pools", wrapAsync(carPoolController.listCarPools));
router.get("/car-pools/new", isLoggedIn, isEmailVerified, carPoolController.renderCreateTrip);
router.post("/car-pools", isLoggedIn, isEmailVerified, validateCarPool, wrapAsync(carPoolController.createTrip));
router.post("/car-pools/clear-all", isLoggedIn, wrapAsync(carPoolController.clearAllCarPools));
router.get("/car-pools/:tripId", wrapAsync(carPoolController.showTrip));
router.get("/car-pools/:tripId/sync", isLoggedIn, wrapAsync(carPoolController.syncTripStateJson));
router.post("/car-pools/:tripId/join", isLoggedIn, isEmailVerified, validateCarPoolJoin, wrapAsync(carPoolController.requestJoin));
router.patch("/car-pools/:tripId/passengers/:passengerId", isLoggedIn, validateCarPoolStatus, wrapAsync(carPoolController.updatePassengerStatus));
router.post("/car-pools/:tripId/messages", isLoggedIn, validateCarPoolMessage, wrapAsync(carPoolController.postMessage));
router.post("/car-pools/:tripId/contact", isLoggedIn, isEmailVerified, validateCarPoolContact, wrapAsync(carPoolController.setContactSharing));

module.exports = router;
