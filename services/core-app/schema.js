const Joi = require("joi");

const CATEGORIES = [
    "Rooms", "Iconic Cities", "Mountains", "Castles", "Amazing Pools",
    "Camping", "Farms", "Arctic", "Mansions", "Caves", "New", "Play",
    "Off-the-grid", "Creative spaces", "Houseboats", "Yurts", "Casas particulares"
];

module.exports.ListingSchema = Joi.object({
    listing: Joi.object({
        title: Joi.string().required(),
        description: Joi.string().required(),
        location: Joi.string().required(),
        country: Joi.string().required(),
        price: Joi.number().required().min(1),
        image: Joi.alternatives().try(
            Joi.string().allow("", null),
            Joi.object({
                url: Joi.string().allow("", null),
                filename: Joi.string().allow("", null)
            })
        ).optional(),
        category: Joi.string().valid(...CATEGORIES).optional(),
        maxGuests: Joi.number().integer().min(1).max(20).optional(),
        bedrooms: Joi.number().integer().min(0).max(20).optional(),
        bathrooms: Joi.number().integer().min(0).max(20).optional(),
        amenities: Joi.array().items(Joi.string()).single().optional(),
        houseRules: Joi.string().allow("", null).max(500).optional(),
        allowRoomSharing: Joi.boolean().truthy("true", "on", "1").falsy("false", "0", "").optional(),
    }).required(),
    deleteImages: Joi.array().items(Joi.string()).single().optional(),
    _amenitiesSubmitted: Joi.string().optional(),
    _roomShareSubmitted: Joi.string().optional(),
});

module.exports.reviewSchema = Joi.object({
    review: Joi.object({
        rating: Joi.number().required().min(1).max(5),
        comment: Joi.string().required()
    }).required()
});

module.exports.bookingSchema = Joi.object({
    booking: Joi.object({
        listing: Joi.string().optional(),
        checkIn: Joi.date().required(),
        checkOut: Joi.date().greater(Joi.ref("checkIn")).required(),
        guests: Joi.number().integer().min(1).max(20).optional(),
        specialRequests: Joi.string().allow("").optional(),
        totalPrice: Joi.number().optional(),
    }).required()
});

module.exports.editBookingDatesSchema = Joi.object({
    booking: Joi.object({
        checkIn: Joi.date().required(),
        checkOut: Joi.date().greater(Joi.ref("checkIn")).required(),
        guests: Joi.number().integer().min(1).max(20).optional(),
    }).required()
});

module.exports.cancelBookingSchema = Joi.object({
    cancellationReason: Joi.string().trim().min(5).max(500).required().messages({
        "string.empty": "Please provide a reason for cancelling this booking.",
        "string.min": "Cancellation reason must be at least 5 characters long.",
        "any.required": "Cancellation reason is required."
    })
});

module.exports.roomShareSchema = Joi.object({
    share: Joi.object({
        listingId: Joi.string().hex().length(24).allow("", null).optional(),
        state: Joi.string().trim().allow("", null).max(100).optional(),
        city: Joi.string().trim().allow("", null).max(100).optional(),
        destination: Joi.string().trim().allow("", null).max(150).optional(),
        category: Joi.string().allow("", null).max(80).optional(),
        maxBudget: Joi.alternatives().try(Joi.number().min(0).max(500000), Joi.string().allow("", null)).optional(),
        checkIn: Joi.date().required(),
        checkOut: Joi.date().greater(Joi.ref("checkIn")).required(),
        maxParticipants: Joi.number().integer().min(2).max(10).required(),
        companionGender: Joi.string().valid("any", "same_gender").optional(),
        smokingPreference: Joi.string().valid("non_smoker", "smoker", "no_preference").optional(),
        sleepSchedule: Joi.string().valid("early_bird", "night_owl", "flexible").optional(),
        note: Joi.string().allow("", null).max(400).optional()
    }).required()
});

module.exports.roomShareSelectStaySchema = Joi.object({
    listingId: Joi.string().hex().length(24).required()
});

module.exports.roomShareJoinSchema = Joi.object({
    introMessage: Joi.string().allow("", null).max(300).optional()
});

module.exports.carPoolSchema = Joi.object({
    trip: Joi.object({
        origin: Joi.string().trim().min(2).max(150).required(),
        destination: Joi.string().trim().min(2).max(150).required(),
        departureAt: Joi.date().greater("now").required(),
        availableSeats: Joi.number().integer().min(1).max(8).required(),
        pricePerSeat: Joi.number().min(0).max(500000).default(0),
        vehicle: Joi.string().trim().allow("").max(100).default(""),
        note: Joi.string().trim().allow("").max(500).default("")
    }).required()
});

module.exports.carPoolJoinSchema = Joi.object({
    requestMessage: Joi.string().trim().allow("").max(300).default("")
});

module.exports.carPoolStatusSchema = Joi.object({
    status: Joi.string().valid("accepted", "rejected").required()
});

module.exports.carPoolMessageSchema = Joi.object({
    message: Joi.string().trim().min(1).max(500).required()
});

module.exports.carPoolContactSchema = Joi.object({
    shareContact: Joi.boolean().truthy("true", "on", "1").falsy("false", "0", "").required()
});

module.exports.itineraryRequestSchema = Joi.object({
    itinerary: Joi.object({
        destination: Joi.string().trim().min(2).max(150).required(),
        days: Joi.number().integer().min(1).max(7).required(),
        dailyHours: Joi.number().min(3).max(14).default(8),
        dailyStartTime: Joi.string().pattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default("09:00"),
        pace: Joi.string().valid("auto", "relaxed", "balanced", "packed").default("auto"),
        travelMode: Joi.string().valid("driving", "walking", "transit").default("driving"),
        countMode: Joi.string().valid("auto", "per_day", "total").default("auto"),
        placesPerDay: Joi.number().integer().min(2).max(8).when("countMode", {
            is: "per_day",
            then: Joi.required(),
            otherwise: Joi.forbidden()
        }),
        totalPlaces: Joi.number().integer().min(1).max(56).when("countMode", {
            is: "total",
            then: Joi.required(),
            otherwise: Joi.forbidden()
        }),
        startDate: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow("").default(""),
        foodPreference: Joi.string().trim().max(160).allow("").default(""),
        startingArea: Joi.string().trim().max(150).allow("").default(""),
        dailyBudget: Joi.alternatives().try(
            Joi.number().min(0).max(10000000),
            Joi.valid("")
        ).optional(),
        interests: Joi.array().items(Joi.string().trim().max(40)).single().optional(),
        bookingId: Joi.string().hex().length(24).allow("", null).optional(),
        listingId: Joi.string().hex().length(24).allow("", null).optional()
    }).required()
}).custom((body, helpers) => {
        const itinerary = body && body.itinerary;
        if (
            !itinerary ||
            typeof itinerary.dailyStartTime !== "string" ||
            !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(itinerary.dailyStartTime) ||
            !Number.isFinite(Number(itinerary.dailyHours))
        ) {
            return body;
        }
        const [startHour, startMinute] = itinerary.dailyStartTime.split(":").map(Number);
    const startMinutes = startHour * 60 + startMinute;
    if (startMinutes + Number(itinerary.dailyHours) * 60 > 24 * 60) {
        return helpers.error("itinerary.midnight");
    }
        if (
            itinerary.countMode === "total" &&
            Number.isFinite(Number(itinerary.totalPlaces)) &&
            Number.isFinite(Number(itinerary.days)) &&
            Number(itinerary.totalPlaces) > Number(itinerary.days) * 8
        ) {
        return helpers.error("itinerary.totalPlaces");
    }
    return body;
}).messages({
    "itinerary.midnight": "Daily start time and exploration hours cannot pass midnight.",
    "itinerary.totalPlaces": "Total places cannot exceed 8 per day."
});

module.exports.itineraryStopSwapSchema = Joi.object({
    swap: Joi.object({
        replacementOrder: Joi.number().integer().min(1).max(56).required()
    }).required()
});

module.exports.adminUserRoleSchema = Joi.object({
    role: Joi.string().valid("user", "host", "admin").required(),
    reason: Joi.string().trim().allow("").max(400).optional()
});

module.exports.adminUserStatusSchema = Joi.object({
    status: Joi.string().valid("active", "suspended", "banned").required(),
    reason: Joi.string().trim().allow("").max(300).optional()
});

module.exports.adminListingModerationSchema = Joi.object({
    moderationStatus: Joi.string().valid("approved", "pending", "paused", "rejected").required(),
    moderationNote: Joi.string().trim().allow("").max(300).optional()
});

module.exports.adminBookingStatusSchema = Joi.object({
    status: Joi.string().valid("pending", "confirmed", "cancelled").required(),
    cancellationReason: Joi.string().trim().allow("").max(500).optional()
});

module.exports.adminBookingRefundSchema = Joi.object({
    refundStatus: Joi.string().valid("not_applicable", "pending", "processed", "failed").required(),
    refundId: Joi.string().trim().allow("").max(120).optional(),
    reason: Joi.string().trim().allow("").max(400).optional()
});

module.exports.adminReasonSchema = Joi.object({
    reason: Joi.string().trim().allow("").max(400).optional()
});
