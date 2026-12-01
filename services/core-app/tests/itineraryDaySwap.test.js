const mongoose = require("mongoose");
const TripItinerary = require("../models/itinerary");
const { swapScheduledStopWithOptional } = require("../services/itineraryDaySwap");
const { itineraryStopSwapSchema } = require("../schema");

function createItinerary() {
    return {
        dailyStartTime: "09:00",
        dailyHours: 8,
        totalDistanceKm: 30,
        totalTravelMins: 75,
        averageVisitMins: 75,
        warnings: [],
        itineraryCheck: {
            status: "passed",
            warnings: [],
            scheduledStopCount: 3,
            optionalStopCount: 1
        },
        dayPlans: [
            {
                dayNumber: 1,
                availableTimeMins: 300,
                visitTimeMins: 150,
                transitionBufferMins: 20,
                plannedTimeMins: 245,
                workloadPercent: 82,
                averageVisitMins: 75,
                estimatedDistanceKm: 20,
                estimatedTravelMins: 45,
                estimatedCostRange: { lowInr: 100, highInr: 200 },
                costEstimateBasis: "AI estimate.",
                warnings: [],
                stops: [
                    {
                        order: 1,
                        name: "Temple",
                        category: "Heritage",
                        durationMins: 90,
                        arrivalTime: "09:00",
                        endTime: "10:30",
                        optional: false,
                        distanceFromPrevKm: 0,
                        travelMinsFromPrev: 0
                    },
                    {
                        order: 2,
                        name: "Ghat",
                        category: "Culture",
                        durationMins: 60,
                        arrivalTime: "11:00",
                        endTime: "12:00",
                        optional: false,
                        distanceFromPrevKm: 4,
                        travelMinsFromPrev: 10
                    },
                    {
                        order: 3,
                        name: "Museum",
                        category: "Museum",
                        durationMins: 90,
                        arrivalTime: "",
                        endTime: "",
                        optional: true,
                        distanceFromPrevKm: 0,
                        travelMinsFromPrev: 0
                    }
                ]
            },
            {
                dayNumber: 2,
                availableTimeMins: 300,
                estimatedDistanceKm: 10,
                estimatedTravelMins: 30,
                stops: [{
                    order: 1,
                    name: "Garden",
                    durationMins: 60,
                    optional: false
                }]
            }
        ]
    };
}

describe("same-day optional-stop swap", () => {
    test("validates the replacement order as a bounded integer", () => {
        expect(itineraryStopSwapSchema.validate({ swap: { replacementOrder: "2" } }).error).toBeUndefined();
        expect(itineraryStopSwapSchema.validate({ swap: { replacementOrder: "2.5" } }).error).toBeDefined();
        expect(itineraryStopSwapSchema.validate({ swap: { replacementOrder: "57" } }).error).toBeDefined();
    });

    test("promotes an optional stop and leaves other days unchanged", () => {
        const itinerary = createItinerary();
        const otherDayBefore = JSON.stringify(itinerary.dayPlans[1]);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(true);
        expect(itinerary.dayPlans[0].stops.map((stop) => [stop.name, stop.optional])).toEqual([
            ["Museum", false],
            ["Ghat", false],
            ["Temple", true]
        ]);
        expect(itinerary.dayPlans[0].stops[0].arrivalTime).toBe("09:00");
        expect(itinerary.dayPlans[0].stops[1].arrivalTime).toBe("10:50");
        expect(itinerary.dayPlans[0].estimatedDistanceKm).toBe(0);
        expect(itinerary.dayPlans[0].estimatedTravelMins).toBe(0);
        expect(itinerary.dayPlans[0].estimatedCostRange).toBeNull();
        expect(itinerary.itineraryCheck.allDaysWithinWindow).toBeNull();
        expect(itinerary.totalDistanceKm).toBe(10);
        expect(itinerary.totalTravelMins).toBe(30);
        expect(JSON.stringify(itinerary.dayPlans[1])).toBe(otherDayBefore);
        expect(itinerary.itineraryCheck.status).toBe("warnings");
    });

    test("swapped itinerary values still satisfy the persisted Mongoose schema", async () => {
        const itinerary = new TripItinerary({
            ...createItinerary(),
            user: new mongoose.Types.ObjectId(),
            destination: "Varanasi",
            days: 2
        });

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(true);
        await expect(itinerary.validate()).resolves.toBeUndefined();
    });

    test("does not mutate the itinerary when a replacement is outside the day", () => {
        const itinerary = createItinerary();
        const before = JSON.stringify(itinerary);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 1
        });

        expect(result.ok).toBe(false);
        expect(JSON.stringify(itinerary)).toBe(before);
    });

    test("rejects a replacement that would exceed the available time window", () => {
        const itinerary = createItinerary();
        itinerary.dayPlans[0].stops[2].durationMins = 240;
        const before = JSON.stringify(itinerary);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/available time window/i);
        expect(JSON.stringify(itinerary)).toBe(before);
    });

    test("rejects a replacement that would push the day past midnight", () => {
        const itinerary = createItinerary();
        itinerary.dailyStartTime = "23:00";
        itinerary.dayPlans[0].stops[2].durationMins = 120;
        const before = JSON.stringify(itinerary);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/midnight/i);
        expect(JSON.stringify(itinerary)).toBe(before);
    });

    test("rejects an optional replacement that duplicates a scheduled place", () => {
        const itinerary = createItinerary();
        itinerary.dayPlans[1].stops[0].name = "Museum";
        const before = JSON.stringify(itinerary);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/already scheduled/i);
        expect(JSON.stringify(itinerary)).toBe(before);
    });

    test("rejects an optional stop with the same name as the selected stop", () => {
        const itinerary = createItinerary();
        itinerary.dayPlans[0].stops[2].name = "Temple";
        const before = JSON.stringify(itinerary);

        const result = swapScheduledStopWithOptional(itinerary, {
            dayNumber: 1,
            stopOrder: 1,
            replacementOrder: 3
        });

        expect(result.ok).toBe(false);
        expect(result.message).toMatch(/different optional place/i);
        expect(JSON.stringify(itinerary)).toBe(before);
    });
});
