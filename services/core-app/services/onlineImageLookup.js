const WIKIMEDIA_USER_AGENT = "WanderlustPlanner/1.0 (https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application)";
const LOOKUP_TIMEOUT_MS = 4000;
const STOP_WORDS = new Set(["the", "of", "at", "in", "on", "and", "near", "to", "with", "for", "a", "an"]);
let openverseCooldownUntil = 0;

const KIND_HINTS = {
    food: "dish cuisine street food restaurant",
    meal: "dish meal cuisine restaurant",
    photo_spot: "scenic landmark viewpoint photography",
    scenery: "scenic landmark travel architecture",
    shopping: "market craft souvenir boutique",
    activity: "travel cultural experience outdoor",
    attraction: "landmark sightseeing travel"
};

function normalizeImageKey(url) {
    return String(url || "").split(/[?#]/, 1)[0].trim().toLowerCase();
}

function isMissingOrLocalImage(url) {
    const clean = String(url || "").trim();
    if (!clean) return true;
    if (clean.includes("itinerary-placeholder.svg") || clean.startsWith("/images/itinerary/")) return true;
    return !/^https?:\/\//i.test(clean);
}

function cleanQueryText(value) {
    return String(value || "")
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function scoreMatch(candidateText, ...references) {
    const candidateTokens = new Set(
        cleanQueryText(candidateText).toLowerCase().split(/[^a-z0-9\u00c0-\u024f]+/).filter((t) => t.length >= 2)
    );
    let score = 0;
    const seen = new Set();
    for (const ref of references) {
        for (const token of cleanQueryText(ref).toLowerCase().split(/[^a-z0-9\u00c0-\u024f]+/)) {
            if (token.length >= 2 && !STOP_WORDS.has(token) && !seen.has(token)) {
                seen.add(token);
                if (candidateTokens.has(token)) score += 1;
            }
        }
    }
    return score;
}

async function fetchJsonWithTimeout(url, headers = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    try {
        const response = await fetch(url, { headers, signal: controller.signal });
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function searchOpenverse(query, references, excludeUrls) {
    if (Date.now() < openverseCooldownUntil) return null;
    const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=10&mature=false`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);
    let payload = null;
    try {
        const response = await fetch(url, { headers: { "User-Agent": WIKIMEDIA_USER_AGENT }, signal: controller.signal });
        if (response.status === 429 || response.status === 503) {
            openverseCooldownUntil = Date.now() + 45000;
            return null;
        }
        if (!response.ok) return null;
        payload = await response.json();
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
    const results = payload && Array.isArray(payload.results) ? payload.results : [];
    if (!results.length) return null;

    const scored = results
        .map((item) => {
            const imgUrl = item && (item.thumbnail || item.url);
            if (typeof imgUrl !== "string" || !imgUrl.startsWith("https://")) return null;
            if (/\.svg(\?|$)/i.test(imgUrl) || imgUrl.toLowerCase().includes("placeholder")) return null;
            if (excludeUrls.has(normalizeImageKey(imgUrl))) return null;

            const tags = Array.isArray(item.tags) ? item.tags.map((t) => t && t.name).filter(Boolean).join(" ") : "";
            const score = scoreMatch(`${item.title || ""} ${tags}`, ...references);
            return { score, item, imgUrl };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (!best) return null;

    const creator = cleanQueryText(best.item.creator);
    const license = best.item.license ? `CC ${String(best.item.license).toUpperCase().replace(/^CC\s*/i, "")}` : "";
    const creditParts = ["Openverse", creator, license].filter(Boolean);
    return {
        imageUrl: best.imgUrl,
        imageCredit: creditParts.join(" · "),
        imageCreditUrl: best.item.foreign_landing_url || best.item.detail_url || best.imgUrl
    };
}

async function searchWikipedia(query, references, excludeUrls) {
    const params = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrsearch: query,
        gsrlimit: "6",
        prop: "pageimages|info|extracts",
        piprop: "thumbnail",
        pithumbsize: "640",
        inprop: "url",
        exintro: "1",
        explaintext: "1",
        exchars: "240",
        format: "json"
    });
    const payload = await fetchJsonWithTimeout(`https://en.wikipedia.org/w/api.php?${params.toString()}`, {
        "User-Agent": WIKIMEDIA_USER_AGENT
    });
    const pages = payload && payload.query && payload.query.pages ? Object.values(payload.query.pages) : [];
    const itemReferences = references.slice(0, 2);
    const scored = pages
        .map((page) => {
            const src = page && page.thumbnail && page.thumbnail.source;
            if (typeof src !== "string" || !src.startsWith("https://") || /\.svg(\?|$)/i.test(src)) return null;
            if (excludeUrls.has(normalizeImageKey(src))) return null;
            const extract = cleanQueryText(page.extract || "");
            const itemScore = scoreMatch(`${page.title || ""} ${extract}`, ...(itemReferences.length ? itemReferences : references));
            if (itemScore === 0) return null;
            const score = itemScore + scoreMatch(`${page.title || ""} ${extract}`, ...references);
            return { score, page, src };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (!best) return null;

    return {
        imageUrl: best.src,
        imageCredit: `Wikipedia · ${best.page.title}`,
        imageCreditUrl: best.page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(String(best.page.title || "").replace(/ /g, "_"))}`
    };
}

async function searchWikimedia(query, references, excludeUrls) {
    const params = new URLSearchParams({
        action: "query",
        generator: "search",
        gsrsearch: query,
        gsrnamespace: "6",
        gsrlimit: "8",
        prop: "imageinfo",
        iiprop: "url|extmetadata|mime",
        iiurlwidth: "500",
        format: "json"
    });
    const payload = await fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, {
        "User-Agent": WIKIMEDIA_USER_AGENT
    });
    const pages = payload && payload.query && payload.query.pages ? Object.values(payload.query.pages) : [];
    const scored = pages
        .map((page) => {
            const info = page && Array.isArray(page.imageinfo) ? page.imageinfo[0] : null;
            if (!info) return null;
            if (info.mime && (!info.mime.startsWith("image/") || info.mime === "image/svg+xml")) return null;
            const src = info.thumburl || info.url;
            if (typeof src !== "string" || !src.startsWith("https://")) return null;
            if (excludeUrls.has(normalizeImageKey(src))) return null;
            const desc = cleanQueryText(info.extmetadata && info.extmetadata.ImageDescription && info.extmetadata.ImageDescription.value);
            const score = scoreMatch(`${page.title || ""} ${desc}`, ...references);
            if (score === 0) return null;
            return { score, page, info, src };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (!best) return null;

    const artist = cleanQueryText(best.info.extmetadata && best.info.extmetadata.Artist && best.info.extmetadata.Artist.value);
    const license = cleanQueryText(best.info.extmetadata && best.info.extmetadata.LicenseShortName && best.info.extmetadata.LicenseShortName.value);
    return {
        imageUrl: best.src,
        imageCredit: ["Wikimedia Commons", artist, license].filter(Boolean).join(" · "),
        imageCreditUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(String(best.page.title || "").replace(/ /g, "_"))}`
    };
}

async function findOnlineImage({ query, locationName = "", destination = "", kind = "", excludeUrls = new Set() }) {
    const cleanName = cleanQueryText(query);
    const cleanLocation = cleanQueryText(locationName);
    const cleanDest = cleanQueryText(destination);
    const kindHint = KIND_HINTS[kind] || "";
    const references = [cleanName, cleanLocation, cleanDest].filter(Boolean);

    const queryVariants = [];
    for (const candidate of [
        [cleanName, cleanLocation, cleanDest].filter(Boolean).join(" "),
        [cleanName, cleanDest].filter(Boolean).join(" "),
        [cleanName, kindHint.split(" ")[0]].filter(Boolean).join(" "),
        cleanName
    ]) {
        const trimmed = cleanQueryText(candidate);
        if (trimmed && !queryVariants.some((q) => q.toLowerCase() === trimmed.toLowerCase())) {
            queryVariants.push(trimmed);
        }
    }

    const preferVisualFirst = ["food", "meal", "shopping", "photo_spot", "activity"].includes(kind);
    for (const q of queryVariants.slice(0, 3)) {
        const order = preferVisualFirst
            ? [searchOpenverse, searchWikipedia, searchWikimedia]
            : [searchWikimedia, searchWikipedia, searchOpenverse];
        for (const provider of order) {
            const found = await provider(q, references, excludeUrls);
            if (found && found.imageUrl) {
                excludeUrls.add(normalizeImageKey(found.imageUrl));
                return found;
            }
        }
    }
    return null;
}

async function enrichItineraryOnlineImages(itinerary, { targetStop = null, maxLookups = 24, timeoutMs = 6000 } = {}) {
    if (!itinerary || process.env.NODE_ENV === "test") {
        return false;
    }

    const usedUrls = new Set();
    const itemsToResolve = [];
    const targetStopName = targetStop ? String(targetStop.name || "").trim().toLowerCase() : "";

    const registerItem = (item, kind, locationName, destination, allowResolve = true) => {
        if (!item) return;
        const rawUrl = String(item.imageUrl || "").trim();
        const key = normalizeImageKey(rawUrl);
        if (!isMissingOrLocalImage(rawUrl) && !usedUrls.has(key)) {
            usedUrls.add(key);
            return;
        }
        if (allowResolve) {
            itemsToResolve.push({ item, kind, locationName, destination });
        }
    };

    const dest = itinerary.destination || "";
    for (const day of itinerary.dayPlans || []) {
        for (const meal of day.meals || []) {
            registerItem(meal, "meal", meal.locationName || dest, dest, !targetStop);
        }
        for (const stop of day.stops || []) {
            const isTargetStop = !targetStop
                || stop === targetStop
                || (targetStopName && String(stop.name || "").trim().toLowerCase() === targetStopName);
            registerItem(stop, "attraction", stop.locationName || dest, dest, isTargetStop);
            const stopLoc = stop.locationName || stop.name || dest;
            for (const item of stop.foods || []) registerItem(item, "food", item.locationName || stopLoc, dest, isTargetStop);
            for (const item of stop.photoSpots || []) registerItem(item, "photo_spot", item.locationName || stopLoc, dest, isTargetStop);
            for (const item of stop.shoppingItems || []) registerItem(item, "shopping", item.locationName || stopLoc, dest, isTargetStop);
            for (const item of stop.activities || []) registerItem(item, "activity", item.locationName || stopLoc, dest, isTargetStop);
            for (const item of stop.localFavorites || []) registerItem(item, "shopping", item.locationName || stopLoc, dest, isTargetStop);
        }
    }

    if (itemsToResolve.length === 0) {
        return false;
    }

    const scopedItems = itemsToResolve.slice(0, maxLookups);
    const deadline = Date.now() + timeoutMs;
    let changed = false;
    const assignedKeys = new Set(usedUrls);
    const CONCURRENCY = 6;
    for (let i = 0; i < scopedItems.length; i += CONCURRENCY) {
        if (Date.now() >= deadline) break;
        const batch = scopedItems.slice(i, i + CONCURRENCY);
        let timeout;
        await Promise.race([
            Promise.all(batch.map(async ({ item, kind, locationName, destination }) => {
                if (Date.now() >= deadline) return;
                let resolved = await findOnlineImage({
                    query: item.name,
                    locationName,
                    destination,
                    kind,
                    excludeUrls: usedUrls
                });
                if (Date.now() < deadline && resolved && resolved.imageUrl) {
                    let resolvedKey = normalizeImageKey(resolved.imageUrl);
                    if (assignedKeys.has(resolvedKey)) {
                        usedUrls.add(resolvedKey);
                        resolved = await findOnlineImage({
                            query: item.name,
                            locationName,
                            destination,
                            kind,
                            excludeUrls: usedUrls
                        });
                        resolvedKey = resolved && resolved.imageUrl ? normalizeImageKey(resolved.imageUrl) : "";
                    }
                    if (Date.now() < deadline && resolved && resolved.imageUrl && resolvedKey && !assignedKeys.has(resolvedKey)) {
                        assignedKeys.add(resolvedKey);
                        usedUrls.add(resolvedKey);
                        item.imageUrl = resolved.imageUrl;
                        item.imageCredit = resolved.imageCredit;
                        item.imageCreditUrl = resolved.imageCreditUrl;
                        if (Array.isArray(item.images)) {
                            item.images = [resolved.imageUrl];
                        }
                        changed = true;
                    }
                }
            })),
            new Promise((resolve) => {
                timeout = setTimeout(resolve, Math.max(50, deadline - Date.now()));
            })
        ]).finally(() => clearTimeout(timeout));
    }

    return changed;
}

module.exports = {
    isMissingOrLocalImage,
    normalizeImageKey,
    findOnlineImage,
    enrichItineraryOnlineImages
};
