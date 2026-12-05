const express = require("express");
const ejsMate = require("ejs-mate");
const path = require("path");

const app = express();
app.set("views", path.join(__dirname, "..", "views"));
app.set("view engine", "ejs");
app.engine("ejs", ejsMate);

function renderResults(itinerary) {
    return new Promise((resolve, reject) => {
        app.render("itineraries/show.ejs", {
            itinerary,
            title: "Test itinerary",
            currUser: null,
            isPrivilegedUser: false,
            csrfToken: "test-token",
            success: [],
            error: []
        }, (error, html) => {
            if (error) return reject(error);
            resolve(html);
        });
    });
}

function getHeadingLevels(html) {
    const mainContent = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/);
    const content = mainContent ? mainContent[1] : html;
    return Array.from(content.matchAll(/<h([1-6])\b/g), (match) => Number(match[1]));
}

describe("itinerary results view", () => {
    test("renders visible checks, day estimates, meal ideas, and print controls", async () => {
        const html = await renderResults({
            _id: "507f1f77bcf86cd799439011",
            destination: "Varanasi",
            days: 1,
            pace: "balanced",
            paceSelection: "auto",
            dailyHours: 8,
            travelMode: "driving",
            averageVisitMins: 90,
            totalDistanceKm: 20,
            totalTravelMins: 45,
            dailyBudget: null,
            weatherStatus: "unavailable",
            generatedContentNotice: "Verify details before travel.",
            warnings: ["Opening hours have not been verified."],
            agentTrace: [{
                stage: "weather_and_opening_days",
                status: "unavailable"
            }],
            itineraryCheck: {
                status: "warnings",
                scheduledStopCount: 1,
                optionalStopCount: 1,
                duplicatePlaceCount: 0,
                expectedDayCount: 1,
                returnedDayCount: 1,
                allDaysWithinWindow: false,
                warnings: ["One stop is outside the available hours."]
            },
            dayPlans: [{
                dayNumber: 1,
                theme: "Heritage",
                estimatedDistanceKm: 20,
                estimatedTravelMins: 45,
                pace: "balanced",
                workloadPercent: 80,
                visitTimeMins: 300,
                transitionBufferMins: 40,
                plannedTimeMins: 340,
                availableTimeMins: 300,
                averageVisitMins: 90,
                estimatedCostRange: { lowInr: 1250, highInr: 1850 },
                costEstimateBasis: "AI estimate per person.",
                warnings: ["Consider removing the optional stop."],
                meals: [{
                    type: "meal",
                    mealPeriod: "breakfast",
                    name: "Kachori breakfast",
                    description: "A local breakfast idea.",
                    locationName: "Kachori Gali",
                    imageUrl: "/images/meal.jpg",
                    directionsUrl: "https://maps.example/meal",
                    estimatedCostRange: { lowInr: 100, highInr: 200 }
                }],
                stops: [{
                    order: 1,
                    name: "Kashi Vishwanath Temple",
                    category: "Heritage",
                    optional: false,
                    arrivalTime: "09:00",
                    endTime: "10:30",
                    durationMins: 90,
                    imageUrl: "/images/place.jpg",
                    imageCredit: "Example source",
                    imageCreditUrl: "",
                    description: "A heritage site.",
                    whyForYou: "",
                    whatToCarry: [],
                    locationName: "Old City",
                    distanceFromPrevKm: 0,
                    travelMinsFromPrev: 0,
                    tips: "",
                    directionsUrl: "https://maps.example/place",
                    estimatedCostRange: { lowInr: 100, highInr: 200 },
                    foods: [],
                    photoSpots: [],
                    shoppingItems: []
                }]
            }]
        });

        expect(html).toContain("Itinerary checks and estimates");
        expect(html).toContain("1 / 1");
        expect(html).toContain("Optional overflow stops");
        expect(html).toContain("One or more days exceed the selected window");
        expect(html).toContain("INR 1,250–1,850");
        expect(html).toContain("Kachori breakfast");
        expect(html).toContain("Suggestions only — not time-booked");
        expect(html).toContain("One stop is outside the available hours.");
        expect(html).toContain('id="printItineraryButton"');
        expect(html).toContain("window.print()");
        expect(html).toContain('aria-label="Open place details for Kashi Vishwanath Temple"');
        expect(html).toContain('href="/itineraries/507f1f77bcf86cd799439011/days/1/stops/1"');
        expect(getHeadingLevels(html)[0]).toBe(1);
        expect(getHeadingLevels(html).every((level, index, levels) =>
            index === 0 || level <= levels[index - 1] + 1
        )).toBe(true);
    });

    test("prints every day and the full details of scheduled and optional places", async () => {
        const html = await renderResults({
            _id: "507f1f77bcf86cd799439011",
            destination: "Varanasi",
            days: 2,
            dayPlans: [{
                dayNumber: 1,
                theme: "Ghats and temples",
                stops: [{
                    order: 1,
                    name: "Morning river walk",
                    address: "South river steps",
                    openingHours: "Open from 06:00",
                    whatToCarry: ["Water bottle"],
                    facilities: ["Accessible entrance"],
                    nearbyAttractions: ["River museum"],
                    directionsUrl: "https://maps.example/river",
                    foods: [{ name: "Riverside tea" }],
                    photoSpots: [{ name: "East-facing lookout" }],
                    shoppingItems: [{ name: "Silk stall" }],
                    localFavorites: [{ name: "Hidden courtyard" }],
                    activities: [{ name: "Morning boat ride" }],
                    extraCategories: [{ title: "Cultural stops", items: [{ name: "Textile workshop" }] }]
                }],
                meals: [{ name: "Breakfast thali", mealPeriod: "breakfast" }],
                foodRecommendations: [{ name: "Evening snack" }],
                shoppingRecommendations: [{ item: "Craft market" }],
                photoSpots: [{ name: "Sunset lookout", tip: "Arrive early." }]
            }, {
                dayNumber: 2,
                theme: "Old City",
                stops: [{ order: 1, name: "Old City library", optional: true, tips: "Ask about the reading room." }]
            }]
        });
        const printout = html.split('class="wl-itinerary-print"')[1].split('<script>')[0];
        for (const detail of [
            "Day 1", "Day 2", "Morning river walk", "Old City library", "Optional stop",
            "South river steps", "Open from 06:00", "Water bottle", "Accessible entrance",
            "River museum", "https://maps.example/river", "Riverside tea", "East-facing lookout",
            "Silk stall", "Hidden courtyard", "Morning boat ride", "Textile workshop",
            "Breakfast thali", "Evening snack", "Craft market", "Sunset lookout", "Ask about the reading room."
        ]) {
            expect(printout).toContain(detail);
        }
    });

    test("labels missing itinerary checks instead of implying they passed", async () => {
        const html = await renderResults({
            destination: "Varanasi",
            days: 1,
            dayPlans: []
        });

        expect(html).toContain("Checks unavailable");
        expect(html).toContain("Repeated place names");
        expect(html).toContain("Not checked");
    });
});
