const fallbacks = require("../public/images/itinerary/fallbacks.json");

const placeholderUrl = "/images/itinerary-placeholder.svg";
const hasPhoto = (url) => Boolean(url && url !== placeholderUrl);

function fillPhoto(item, fallback) {
    if (!hasPhoto(item.imageUrl)) Object.assign(item, fallback);
    return item.imageUrl.startsWith("/images/itinerary/") || item.imageCredit?.startsWith("Area photo ·")
        ? 1
        : 0;
}

function fillItineraryPhotos(itinerary) {
    let photoCount = 0;
    let alternativeCount = 0;
    function addPhoto(item, fallback) {
        photoCount += 1;
        alternativeCount += fillPhoto(item, fallback);
    }

    for (const day of itinerary.dayPlans || []) {
        for (const meal of day.meals || []) addPhoto(meal, fallbacks.food);
        for (const stop of day.stops || []) {
            const savedPhoto = (stop.images || []).find(hasPhoto);
            if (!hasPhoto(stop.imageUrl) && savedPhoto) stop.imageUrl = savedPhoto;
            addPhoto(stop, fallbacks.scenery);
            if (!savedPhoto) stop.images = [stop.imageUrl];
            const nearbyPhoto = stop.imageCreditUrl && !stop.imageUrl.startsWith("/images/itinerary/")
                ? {
                    imageUrl: stop.imageUrl,
                    imageCredit: `Area photo · ${stop.imageCredit || stop.name}`,
                    imageCreditUrl: stop.imageCreditUrl
                }
                : fallbacks.scenery;
            for (const item of stop.foods || []) addPhoto(item, fallbacks.food);
            for (const item of stop.photoSpots || []) addPhoto(item, nearbyPhoto);
            for (const item of stop.shoppingItems || []) addPhoto(item, fallbacks.shopping);
            for (const item of stop.localFavorites || []) {
                if (stop.shoppingItems?.length) fillPhoto(item, fallbacks.shopping);
                else addPhoto(item, fallbacks.shopping);
            }
        }
    }

    const trace = (itinerary.agentTrace || []).find(({ stage }) => stage === "image_enrichment");
    if (trace && photoCount) {
        trace.status = "completed";
        trace.message = alternativeCount
            ? `All ${photoCount} cards have photos, including ${alternativeCount} labeled alternatives.`
            : `Found a photo for all ${photoCount} cards.`;
    }
    if (alternativeCount) {
        itinerary.warnings = (itinerary.warnings || []).filter((warning) =>
            !warning.includes("use the local placeholder") && !warning.includes("cards show labeled alternative photos")
        );
        itinerary.warnings.push(`${alternativeCount} cards show labeled alternative photos when a matching image is unavailable.`);
    }
    return itinerary;
}

module.exports = { fillItineraryPhotos };
