const { itineraryRequestSchema } = require("../schema");

function validateItinerary(overrides = {}) {
    return itineraryRequestSchema.validate({
        itinerary: {
            destination: "Varanasi, India",
            days: 1,
            dailyHours: 3,
            dailyStartTime: "21:00",
            ...overrides
        }
    });
}

describe("itinerary request validation", () => {
    test("accepts boundary values and allows an empty interests list", () => {
        const { error, value } = validateItinerary({
            interests: [],
            foodPreference: "  vegetarian  ",
            startingArea: "  Assi Ghat  "
        });

        expect(error).toBeUndefined();
        expect(value.itinerary.foodPreference).toBe("vegetarian");
        expect(value.itinerary.startingArea).toBe("Assi Ghat");
    });

    test.each([
        [{ days: 8 }],
        [{ dailyHours: 2 }],
        [{ dailyHours: 14.5 }],
        [{ countMode: "per_day", placesPerDay: 1 }],
        [{ countMode: "total", totalPlaces: 57 }],
        [{ dailyStartTime: "21:01" }]
    ])("rejects invalid trip settings: %o", (overrides) => {
        expect(validateItinerary(overrides).error).toBeDefined();
    });

    test("rejects a total-place count above the trip-wide per-day limit", () => {
        const { error } = validateItinerary({
            days: 1,
            countMode: "total",
            totalPlaces: 9
        });

        expect(error).toBeDefined();
        expect(error.message).toContain("8 per day");
    });
});
