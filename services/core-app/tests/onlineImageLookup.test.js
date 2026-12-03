const {
    isMissingOrLocalImage,
    normalizeImageKey,
    findOnlineImage,
    enrichItineraryOnlineImages
} = require("../services/onlineImageLookup");

describe("onlineImageLookup", () => {
    const originalFetch = global.fetch;
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
        global.fetch = originalFetch;
        process.env.NODE_ENV = originalNodeEnv;
        jest.restoreAllMocks();
    });

    test("isMissingOrLocalImage flags empty, local fallback, and SVG placeholders", () => {
        expect(isMissingOrLocalImage("")).toBe(true);
        expect(isMissingOrLocalImage(null)).toBe(true);
        expect(isMissingOrLocalImage("/images/itinerary-placeholder.svg")).toBe(true);
        expect(isMissingOrLocalImage("/images/itinerary/food.jpg")).toBe(true);
        expect(isMissingOrLocalImage("https://cdn.example.org/tokyo-ramen.jpg")).toBe(false);
    });

    test("findOnlineImage prefers Openverse for food and skips excluded or SVG images", async () => {
        global.fetch = jest.fn(async (url) => {
            if (String(url).includes("api.openverse.org")) {
                return {
                    ok: true,
                    json: async () => ({
                        results: [
                            { title: "SVG icon", thumbnail: "https://cdn.example.org/icon.svg" },
                            { title: "Used ramen", thumbnail: "https://cdn.example.org/used-ramen.jpg" },
                            {
                                title: "Tonkotsu Ramen Shibuya",
                                thumbnail: "https://cdn.example.org/fresh-ramen.jpg",
                                creator: "Foodie",
                                license: "by",
                                foreign_landing_url: "https://openverse.org/ramen"
                            }
                        ]
                    })
                };
            }
            return { ok: true, json: async () => ({}) };
        });

        const excludeUrls = new Set([normalizeImageKey("https://cdn.example.org/used-ramen.jpg")]);
        const result = await findOnlineImage({
            query: "Tonkotsu Ramen",
            locationName: "Shibuya",
            destination: "Tokyo",
            kind: "food",
            excludeUrls
        });

        expect(result).toEqual({
            imageUrl: "https://cdn.example.org/fresh-ramen.jpg",
            imageCredit: "Openverse · Foodie · CC BY",
            imageCreditUrl: "https://openverse.org/ramen"
        });
        expect(excludeUrls.has(normalizeImageKey("https://cdn.example.org/fresh-ramen.jpg"))).toBe(true);
    });

    test("enrichItineraryOnlineImages scopes to targetStop and enforces uniqueness", async () => {
        process.env.NODE_ENV = "development";
        let counter = 0;
        global.fetch = jest.fn(async () => {
            const id = ++counter;
            return {
                ok: true,
                json: async () => ({
                    results: [
                        {
                            title: `Unique card photo ${id}`,
                            thumbnail: `https://cdn.example.org/card-${id}.jpg`,
                            creator: "Author",
                            license: "cc0",
                            foreign_landing_url: `https://openverse.org/${id}`
                        }
                    ]
                })
            };
        });

        const stop1 = {
            name: "Senso-ji Temple",
            imageUrl: "https://cdn.example.org/sensoji.jpg",
            foods: [{ name: "Melonpan", imageUrl: "/images/itinerary/food.jpg" }],
            photoSpots: [{ name: "Lantern Gate", imageUrl: "/images/itinerary-placeholder.svg" }],
            shoppingItems: [{ name: "Crafts", imageUrl: "https://cdn.example.org/sensoji.jpg" }],
            activities: [{ name: "Kimono Walk", imageUrl: "" }]
        };
        const stop2 = {
            name: "Meiji Shrine",
            imageUrl: ""
        };
        const itinerary = {
            destination: "Tokyo",
            dayPlans: [{ meals: [], stops: [stop1, stop2] }]
        };

        const changed = await enrichItineraryOnlineImages(itinerary, { targetStop: stop1 });
        expect(changed).toBe(true);
        expect(stop2.imageUrl).toBe("");
        const urls = [
            stop1.imageUrl,
            stop1.foods[0].imageUrl,
            stop1.photoSpots[0].imageUrl,
            stop1.shoppingItems[0].imageUrl,
            stop1.activities[0].imageUrl
        ];
        expect(urls.every((u) => u.startsWith("https://cdn.example.org/"))).toBe(true);
        expect(new Set(urls).size).toBe(5);
    });
});
