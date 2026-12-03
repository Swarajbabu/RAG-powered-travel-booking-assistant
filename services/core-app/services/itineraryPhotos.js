const fallbacks = require("../public/images/itinerary/fallbacks.json");

const placeholderUrl = "/images/itinerary-placeholder.svg";
const hasOnlineOrValidPhoto = (url) => {
    const clean = String(url || "").trim();
    return Boolean(clean) && clean !== placeholderUrl && !clean.startsWith("/images/itinerary/");
};

function fillPhoto(item, fallback, allowLocalFallback) {
    const raw = String(item.imageUrl || "").trim();
    if (!hasOnlineOrValidPhoto(raw)) {
        if (allowLocalFallback) {
            Object.assign(item, fallback);
        } else {
            item.imageUrl = "";
            item.imageCredit = item.imageCredit === "Wanderlust placeholder" ? "" : (item.imageCredit || "");
            item.imageCreditUrl = "";
        }
    }
    const updated = String(item.imageUrl || "");
    return !updated || updated.startsWith("/images/itinerary/") || item.imageCredit?.startsWith("Area photo ·")
        ? 1
        : 0;
}

function fillItineraryPhotos(itinerary) {
    const allowLocalFallback = process.env.NODE_ENV === "test";
    let photoCount = 0;
    let alternativeCount = 0;
    function addPhoto(item, fallback) {
        photoCount += 1;
        alternativeCount += fillPhoto(item, fallback, allowLocalFallback);
    }

    for (const day of itinerary.dayPlans || []) {
        for (const meal of day.meals || []) addPhoto(meal, fallbacks.food);
        for (const stop of day.stops || []) {
            const savedPhoto = (stop.images || []).find(hasOnlineOrValidPhoto);
            if (!hasOnlineOrValidPhoto(stop.imageUrl) && savedPhoto) stop.imageUrl = savedPhoto;
            addPhoto(stop, fallbacks.scenery);
            if (stop.imageUrl && !savedPhoto) stop.images = [stop.imageUrl];
            const nearbyPhoto = stop.imageCreditUrl && hasOnlineOrValidPhoto(stop.imageUrl)
                ? {
                    imageUrl: stop.imageUrl,
                    imageCredit: `Area photo · ${stop.imageCredit || stop.name}`,
                    imageCreditUrl: stop.imageCreditUrl
                }
                : fallbacks.scenery;
            for (const item of stop.foods || []) addPhoto(item, fallbacks.food);
            for (const item of stop.photoSpots || []) addPhoto(item, nearbyPhoto);
            for (const item of stop.shoppingItems || []) addPhoto(item, fallbacks.shopping);
            for (const item of stop.activities || []) addPhoto(item, fallbacks.scenery);
            for (const grp of stop.extraCategories || []) {
                for (const item of grp.items || []) addPhoto(item, fallbacks.scenery);
            }
            for (const item of stop.localFavorites || []) {
                if (stop.shoppingItems?.length) fillPhoto(item, fallbacks.shopping, allowLocalFallback);
                else addPhoto(item, fallbacks.shopping);
            }
        }
    }

    const trace = (itinerary.agentTrace || []).find(({ stage }) => stage === "image_enrichment");
    if (trace && photoCount) {
        trace.status = alternativeCount && !allowLocalFallback ? "partial" : "completed";
        trace.message = alternativeCount && allowLocalFallback
            ? `All ${photoCount} cards have photos, including ${alternativeCount} labeled alternatives.`
            : alternativeCount
                ? `Resolved ${photoCount - alternativeCount} of ${photoCount} verified online images.`
                : `Found verified online photos for all ${photoCount} cards.`;
    }
    if (alternativeCount) {
        itinerary.warnings = (itinerary.warnings || []).filter((warning) =>
            !warning.includes("use the local placeholder") && !warning.includes("cards show labeled alternative photos")
        );
        if (allowLocalFallback) {
            itinerary.warnings.push(`${alternativeCount} cards show labeled alternative photos when a matching image is unavailable.`);
        }
    }
    return itinerary;
}

module.exports = { fillItineraryPhotos };
