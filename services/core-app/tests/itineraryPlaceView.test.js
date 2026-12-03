const express = require("express");
const ejsMate = require("ejs-mate");
const path = require("path");

const app = express();
app.set("views", path.join(__dirname, "..", "views"));
app.set("view engine", "ejs");
app.engine("ejs", ejsMate);

function renderPlace({ itinerary = { _id: "itinerary-id" }, day = { dayNumber: 1 }, stop, swapOptions = [] }) {
    return new Promise((resolve, reject) => {
        app.render("itineraries/place.ejs", {
            itinerary,
            day,
            stop,
            swapOptions,
            title: "Test place",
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

describe("itinerary place details view", () => {
    test("renders stop information, all recommendation groups, and a same-day swap form", async () => {
        const html = await renderPlace({
            stop: {
                order: 1,
                name: "Kashi Vishwanath Temple",
                category: "Heritage",
                description: "A historic temple.",
                locationName: "Old City",
                imageUrl: "/images/temple.jpg",
                directionsUrl: "https://maps.example/temple",
                arrivalTime: "09:00",
                endTime: "10:30",
                durationMins: 90,
                optional: false,
                foods: [{
                    name: "Kachori",
                    description: "Local breakfast.",
                    locationName: "Kachori Gali",
                    imageUrl: "/images/food.jpg",
                    directionsUrl: "https://maps.example/food"
                }],
                photoSpots: [{
                    name: "Riverfront",
                    description: "Golden-hour view.",
                    locationName: "Dashashwamedh Ghat"
                }],
                shoppingItems: [{
                    name: "Silk textile",
                    locationName: "Thatheri Bazaar"
                }],
                localFavorites: [{
                    name: "Wooden toy",
                    locationName: "Old City"
                }]
            },
            swapOptions: [{ order: 4, name: "Museum", durationMins: 90 }]
        });

        expect(html).toContain("Kashi Vishwanath Temple");
        expect(html).toContain("Visit time");
        expect(html).toContain("90 minutes");
        expect(html).toContain("Entry cost");
        expect(html).toContain("Location");
        expect(html).toContain("Category");
        expect(html).toContain("Heritage");
        expect(html).toContain("itinerary-place-facts-grid");
        expect(html).toContain("itinerary-place-rec-grid");
        expect(html).toContain('data-rec-count="4"');
        expect(html).toContain('data-rec-pos="1"');
        expect(html).toContain('data-rec-status');
        expect(html).not.toContain("itinerary-place-recommendation-group");
        expect(html).not.toContain("data-rec-reset");
        expect(html).toMatch(/itinerary-place-rec-tab is-active[\s\S]*?data-rec-filter="all"[\s\S]*?aria-pressed="true"[\s\S]*?All[\s\S]*?<span class="itinerary-place-rec-tab__count">4<\/span>/);
        expect(html).toContain("Food nearby");
        expect(html).toContain("Kachori");
        expect(html).toContain("Photo ideas");
        expect(html).toContain("Riverfront");
        expect(html).toContain("Shopping &amp; favorites");
        expect(html).toContain("Shopping");
        expect(html).not.toContain("Local pick");
        expect(html).toContain("Silk textile");
        expect(html).toContain("Wooden toy");
        expect(html).toContain("swap[replacementOrder]");
        expect(html).toContain("Only this day's scheduled stop changes");
        expect(html).toContain("https://maps.example/food");
        expect(html).toContain("_csrf");
        expect(html).toContain('aria-label="Breadcrumb"');
        expect(html).toContain('aria-label="Place overview"');
        expect(html).toContain('for="replacementOrder"');
        expect(html).toContain('id="replacementOrder"');
        expect(html).toContain('alt="Photo of Kashi Vishwanath Temple"');
        expect(html).toContain('rel="noopener noreferrer"');
        expect(getHeadingLevels(html)[0]).toBe(1);
        expect(getHeadingLevels(html).every((level, index, levels) =>
            index === 0 || level <= levels[index - 1] + 1
        )).toBe(true);
        const imageTags = Array.from(html.matchAll(/<img\b[^>]*>/g), (match) => match[0]);
        expect(imageTags.length).toBeGreaterThan(0);
        expect(imageTags.every((tag) => /\balt=/.test(tag))).toBe(true);
    });

    test("escapes untrusted place descriptions and explains when no recommendations exist", async () => {
        const html = await renderPlace({
            stop: {
                order: 1,
                name: "Museum",
                category: "Culture",
                description: "<script>alert(1)</script>",
                durationMins: 60,
                optional: true,
                foods: [],
                photoSpots: [],
                shoppingItems: [],
                localFavorites: []
            }
        });

        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(html).not.toContain("<script>alert(1)</script>");
        expect(html).toContain("No nearby food, photo, or shopping suggestions");
        expect(html).not.toContain("Swap with an optional place");
    });

    test("deduplicates identical items mirrored across shoppingItems and localFavorites", async () => {
        const sharedShoppingItem = {
            name: "Adventure Gear",
            description: "Rental gear for zip-line and paragliding.",
            locationName: "Solang Valley adventure center"
        };
        const html = await renderPlace({
            stop: {
                order: 1,
                name: "Solang Valley",
                category: "Adventure",
                durationMins: 120,
                optional: false,
                foods: [
                    { name: "Kashmiri Dum Aloo", locationName: "Solang Valley cafe" },
                    { name: "Kashmiri Chai", locationName: "Solang Valley cafe" }
                ],
                photoSpots: [
                    { name: "Paragliding Launch Point", locationName: "Solang Valley" }
                ],
                shoppingItems: [sharedShoppingItem],
                localFavorites: [{ ...sharedShoppingItem }]
            }
        });

        const matches = html.match(/Adventure Gear<\/h3>/g) || [];
        expect(matches).toHaveLength(1);
        expect(html.match(/class="card itinerary-place-rec-card"/g) || []).toHaveLength(4);
    });

    test("renders a day and place quick-navigation selector when multiple days or stops exist", async () => {
        const day1Stops = [
            { order: 1, name: "Dal Lake", arrivalTime: "09:00", optional: false },
            { order: 2, name: "Mughal Gardens", arrivalTime: "11:30", optional: false }
        ];
        const day2Stops = [
            { order: 1, name: "Shankaracharya Temple", arrivalTime: "09:30", optional: false },
            { order: 2, name: "Pari Mahal", optional: true }
        ];
        const html = await renderPlace({
            itinerary: {
                _id: "itin-123",
                dayPlans: [
                    { dayNumber: 1, stops: day1Stops },
                    { dayNumber: 2, stops: day2Stops }
                ]
            },
            day: { dayNumber: 2 },
            stop: {
                ...day2Stops[0],
                category: "Heritage",
                durationMins: 75,
                foods: [],
                photoSpots: [],
                shoppingItems: [],
                localFavorites: []
            }
        });

        expect(html).toContain('id="placeNavDaySelect"');
        expect(html).toContain('id="placeNavStopSelect"');
        expect(html).not.toContain('id="placeNavGoBtn"');
        expect(html).toContain("Day 1");
        expect(html).toContain("Day 2");
        expect(html).toContain("Dal Lake");
        expect(html).toContain("Shankaracharya Temple");
        expect(html).toContain("Pari Mahal (Optional)");
        expect(html).not.toContain("Swap with an optional place");
        expect(html).not.toContain("There are no unused optional places");
        expect(getHeadingLevels(html)[0]).toBe(1);
    });
});
