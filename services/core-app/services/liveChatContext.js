const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const Itinerary = require("../models/itinerary");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const User = require("../models/user");

const PUBLIC_LISTING_MODERATION = { $nin: ["pending", "paused", "rejected"] };
const MAX_RESULTS = 5;

const STOP_WORDS = new Set([
    "a", "an", "and", "any", "are", "around", "at", "available", "be", "below",
    "best", "book", "booking", "can", "cheap", "cheapest", "cost", "dates", "do",
    "find", "for", "free", "from", "get", "guests", "have", "here", "hotel", "how",
    "i", "in", "incl", "including", "is", "it", "less", "list", "listing", "listings",
    "looking", "many", "me", "much", "my", "near", "night", "nights", "now", "of",
    "on", "open", "per", "place", "places", "pool", "pools", "price", "properties",
    "property", "rate", "rates", "recommend", "room", "rooms", "search", "share",
    "shares", "show", "stay", "stays", "tell", "than", "that", "the", "there",
    "this", "to", "top", "under", "what", "when", "where", "which", "with", "within",
    "you", "your", "gst", "inr", "rs", "rupees"
]);

function escapeRegex(value) {
    return String(value || "").replace(/[/\-\\^$*+?.()|[\]{}]/g, "\\$&");
}

function formatDate(d) {
    if (!d) return null;
    const dt = new Date(d);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
}

function extractListingIdFromPageContext(pageContext) {
    const match = String(pageContext || "").match(/\/listings\/([a-f0-9]{24})(?:\/|$|\?)/i);
    return match && mongoose.Types.ObjectId.isValid(match[1]) ? match[1] : null;
}

function extractMaxPrice(question) {
    const match = String(question || "").match(/(?:under|below|less\s+than|max(?:imum)?|within|upto|up\s+to|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]{1,7})/i);
    if (!match) return null;
    const val = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(val) && val > 0 ? val : null;
}

function extractMinGuests(question) {
    const match = String(question || "").match(/(\d+)\s*(?:guests?|people|persons?|travelers?|travellers?)/i);
    if (!match) return null;
    const val = Number(match[1]);
    return Number.isFinite(val) && val >= 1 && val <= 20 ? val : null;
}

function extractSearchLocationTokens(question) {
    const q = String(question || "");
    const inMatch = q.match(/\b(?:in|near|at|around|to|for)\s+([A-Za-z][A-Za-z\s]{1,30}?)(?=\s+(?:under|below|for|from|with|between|this|next|available|on)\b|[?.!,]|$)/i);
    if (inMatch) {
        const candidate = inMatch[1].trim();
        const words = candidate.split(/\s+/).filter((w) => !STOP_WORDS.has(w.toLowerCase()));
        if (words.length > 0) {
            return words.join(" ");
        }
    }

    const cleaned = q
        .replace(/[^A-Za-z\s]/g, " ")
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w.toLowerCase()));
    return cleaned.slice(0, 2).join(" ");
}

function extractIsoDateWindow(question) {
    const matches = String(question || "").match(/\b\d{4}-\d{2}-\d{2}\b/g);
    if (!matches || matches.length < 2) return null;
    const checkIn = new Date(matches[0]);
    const checkOut = new Date(matches[1]);
    if (Number.isNaN(checkIn.getTime()) || Number.isNaN(checkOut.getTime()) || checkOut <= checkIn) {
        return null;
    }
    return { checkIn, checkOut };
}

function serializePublicListing(listingDoc) {
    const price = Number(listingDoc.price || 0);
    return {
        id: listingDoc._id.toString(),
        title: listingDoc.title,
        location: listingDoc.location,
        country: listingDoc.country,
        category: listingDoc.category || "Rooms",
        nightlyPriceInr: price,
        nightlyWith18PercentGstInr: Math.round(price * 1.18),
        maxGuests: listingDoc.maxGuests || 4,
        bedrooms: listingDoc.bedrooms ?? 1,
        bathrooms: listingDoc.bathrooms ?? 1,
        amenities: Array.isArray(listingDoc.amenities) ? listingDoc.amenities.slice(0, 6) : [],
        allowRoomSharing: Boolean(listingDoc.allowRoomSharing),
        isFeatured: Boolean(listingDoc.isFeatured),
        url: `/listings/${listingDoc._id}`
    };
}

function activeBookingOverlapQuery(dateWindow) {
    const now = new Date();
    const base = {
        $or: [
            { status: "confirmed" },
            { status: "pending", expiresAt: null },
            { status: "pending", expiresAt: { $gt: now } }
        ]
    };
    if (dateWindow) {
        base.checkIn = { $lt: dateWindow.checkOut };
        base.checkOut = { $gt: dateWindow.checkIn };
    } else {
        base.checkOut = { $gte: now };
    }
    return base;
}

function detectIntents(question, pageListingId) {
    const q = String(question || "").toLowerCase();
    const wantsPersonal = /\b(my\s+(?:booking|bookings|reservation|reservations|stay|stays|refund|refunds|trip|trips|itinerary|itineraries|wishlist|saved|account|profile|listings?|revenue|earnings)|i\s+(?:booked|saved|reserved))\b/i.test(q);
    const wantsAvailability = /\b(available|availability|free|vacant|dates?|check-?in|check-?out|this weekend)\b/i.test(q);
    const wantsRoomShares = /\b(room\s*share|roommate|companion|co-?traveler|split\s*stay|shared\s*stay)\b/i.test(q);
    const wantsCarPools = /\b(car\s*pool|carpool|ride|rides|driver|seat|seats)\b/i.test(q);
    const wantsAdmin = /\b(admin|moderation|paused|failed\s+job|failed\s+jobs|refund\s+queue|suspended\s+users?|platform\s+stats)\b/i.test(q);
    const wantsStays = Boolean(
        pageListingId ||
        wantsAvailability ||
        /\b(stay|stays|listing|listings|villa|villas|hotel|hotels|cabin|resort|property|properties|houseboat|yurt|castle|under|below|cheap|cheapest|price|prices|cost|gst|featured|highest|lowest|pet|wifi|wi-fi|parking|pool|amenities|house\s*rules|how\s+many\s+stays|recommend|find|show|where)\b/i.test(q)
    );

    return { wantsPersonal, wantsAvailability, wantsRoomShares, wantsCarPools, wantsAdmin, wantsStays };
}

async function buildLiveChatContext({ question, pageContext = "", user = null }) {
    if (mongoose.connection.readyState !== 1) {
        return null;
    }

    const pageListingId = extractListingIdFromPageContext(pageContext);
    const intents = detectIntents(question, pageListingId);
    if (
        !intents.wantsStays &&
        !intents.wantsAvailability &&
        !intents.wantsRoomShares &&
        !intents.wantsCarPools &&
        !intents.wantsPersonal &&
        !intents.wantsAdmin
    ) {
        return null;
    }

    const liveContext = {
        generatedAt: new Date().toISOString()
    };

    const tasks = [];
    const dateWindow = extractIsoDateWindow(question);

    // 1. Current listing page context (if user is viewing /listings/:id)
    if (pageListingId) {
        tasks.push((async () => {
            const listing = await Listing.findOne({
                _id: pageListingId,
                moderationStatus: PUBLIC_LISTING_MODERATION
            })
                .populate({ path: "reviews", select: "rating comment createdAt", options: { sort: { createdAt: -1 }, limit: 3 } })
                .select("title location country price category maxGuests bedrooms bathrooms amenities houseRules allowRoomSharing isFeatured reviews");

            if (!listing) return;

            const bookedWindows = await Booking.find({
                listing: listing._id,
                ...activeBookingOverlapQuery(dateWindow)
            })
                .select("checkIn checkOut status")
                .sort({ checkIn: 1 })
                .limit(6);

            const reviews = Array.isArray(listing.reviews) ? listing.reviews : [];
            const ratingSum = reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0);

            liveContext.currentListing = {
                ...serializePublicListing(listing),
                houseRules: listing.houseRules || "",
                reviewCount: reviews.length,
                averageSampleRating: reviews.length > 0 ? Number((ratingSum / reviews.length).toFixed(1)) : null,
                recentReviews: reviews.map((r) => ({
                    rating: r.rating,
                    comment: String(r.comment || "").slice(0, 160)
                })),
                upcomingBookedDates: bookedWindows.map((b) => ({
                    checkIn: formatDate(b.checkIn),
                    checkOut: formatDate(b.checkOut),
                    status: b.status
                })),
                ...(dateWindow ? {
                    requestedWindowAvailable: bookedWindows.length === 0,
                    requestedWindow: {
                        checkIn: formatDate(dateWindow.checkIn),
                        checkOut: formatDate(dateWindow.checkOut)
                    }
                } : {})
            };
        })());
    }

    // 2. Public stay search & platform inventory counts
    if (intents.wantsStays) {
        tasks.push((async () => {
            const filter = { moderationStatus: PUBLIC_LISTING_MODERATION };
            const maxPrice = extractMaxPrice(question);
            const minGuests = extractMinGuests(question);

            if (maxPrice !== null) filter.price = { $lte: maxPrice };
            if (minGuests !== null) filter.maxGuests = { $gte: minGuests };

            const matchedCategory = (Listing.CATEGORIES || []).find((cat) =>
                new RegExp(`\\b${escapeRegex(cat)}\\b`, "i").test(question)
            );
            if (matchedCategory) filter.category = matchedCategory;

            const matchedAmenities = (Listing.AMENITIES || []).filter((am) =>
                question.toLowerCase().includes(am.toLowerCase()) ||
                (am === "Pet Friendly" && /\bpet/i.test(question)) ||
                (am === "High-Speed Wi-Fi" && /\bwi-?fi\b/i.test(question)) ||
                (am === "Free Parking" && /\bparking\b/i.test(question))
            );
            if (matchedAmenities.length > 0) filter.amenities = { $all: matchedAmenities };

            if (/\broom\s*shar/i.test(question)) filter.allowRoomSharing = true;
            if (/\bfeatured\b/i.test(question)) filter.isFeatured = true;

            const locQuery = extractSearchLocationTokens(question);
            if (locQuery) {
                const rx = new RegExp(escapeRegex(locQuery), "i");
                filter.$or = [{ location: rx }, { country: rx }, { title: rx }];
            }

            if (dateWindow) {
                const unavailableIds = await Booking.distinct("listing", activeBookingOverlapQuery(dateWindow));
                if (unavailableIds.length > 0) {
                    filter._id = { $nin: unavailableIds };
                }
            }

            const sortObj = /\b(cheap|cheapest|lowest|budget)\b/i.test(question)
                ? { price: 1 }
                : /\b(expensive|luxury|highest)\b/i.test(question)
                    ? { price: -1 }
                    : { isFeatured: -1, _id: -1 };

            let [totalPublicStays, matchingStaysCount, matchingStays] = await Promise.all([
                Listing.countDocuments({ moderationStatus: PUBLIC_LISTING_MODERATION }),
                Listing.countDocuments(filter),
                Listing.find(filter)
                    .select("title location country price category maxGuests bedrooms bathrooms amenities allowRoomSharing isFeatured")
                    .sort(sortObj)
                    .limit(MAX_RESULTS)
            ]);

            // Broaden if overly strict keyword filter matched zero stays while user asked generally
            if (matchingStays.length === 0 && filter.$or) {
                delete filter.$or;
                matchingStaysCount = await Listing.countDocuments(filter);
                matchingStays = await Listing.find(filter)
                    .select("title location country price category maxGuests bedrooms bathrooms amenities allowRoomSharing isFeatured")
                    .sort(sortObj)
                    .limit(MAX_RESULTS);
            }

            liveContext.stays = {
                totalPublicStays,
                matchingCount: matchingStaysCount,
                appliedFilters: {
                    maxPrice,
                    minGuests,
                    category: matchedCategory || null,
                    amenities: matchedAmenities,
                    locationHint: locQuery || null,
                    dateWindow: dateWindow
                        ? { checkIn: formatDate(dateWindow.checkIn), checkOut: formatDate(dateWindow.checkOut) }
                        : null
                },
                results: matchingStays.map(serializePublicListing)
            };
        })());
    }

    // 3. Open Room-Share Pools
    if (intents.wantsRoomShares) {
        tasks.push((async () => {
            const now = new Date();
            const [openCount, pools] = await Promise.all([
                RoomSharePool.countDocuments({ status: "open", checkOut: { $gte: now } }),
                RoomSharePool.find({ status: "open", checkOut: { $gte: now } })
                    .populate("listing", "title location price")
                    .select("destination city state checkIn checkOut maxParticipants maxBudget companionGender sleepSchedule smokingPreference participants")
                    .sort({ checkIn: 1 })
                    .limit(MAX_RESULTS)
            ]);

            liveContext.roomShares = {
                openCount,
                results: pools.map((p) => {
                    const acceptedCount = (p.participants || []).filter((m) => m.joinStatus === "accepted").length;
                    return {
                        id: p._id.toString(),
                        stayTitle: p.listing ? p.listing.title : null,
                        destination: p.destination || p.city || p.state || "Flexible",
                        checkIn: formatDate(p.checkIn),
                        checkOut: formatDate(p.checkOut),
                        spotsRemaining: Math.max(0, Number(p.maxParticipants || 2) - acceptedCount),
                        maxParticipants: p.maxParticipants,
                        maxBudgetInr: p.maxBudget || null,
                        companionGender: p.companionGender || "any",
                        url: `/room-shares/${p._id}`
                    };
                })
            };
        })());
    }

    // 4. Open Car Pools
    if (intents.wantsCarPools) {
        tasks.push((async () => {
            const now = new Date();
            const [openCount, rides] = await Promise.all([
                CarPool.countDocuments({ status: "open", departureAt: { $gte: now } }),
                CarPool.find({ status: "open", departureAt: { $gte: now } })
                    .select("origin destination departureAt availableSeats pricePerSeat vehicle")
                    .sort({ departureAt: 1 })
                    .limit(MAX_RESULTS)
            ]);

            liveContext.carPools = {
                openCount,
                results: rides.map((r) => ({
                    id: r._id.toString(),
                    origin: r.origin,
                    destination: r.destination,
                    departureAt: formatDate(r.departureAt),
                    availableSeats: r.availableSeats,
                    pricePerSeatInr: Number(r.pricePerSeat || 0),
                    vehicle: r.vehicle || "Car",
                    url: `/car-pools/${r._id}`
                }))
            };
        })());
    }

    // 5. Personal User Context (strictly scoped to req.user._id)
    if (intents.wantsPersonal) {
        if (!user || !user._id) {
            liveContext.personal = {
                authRequired: true,
                loginUrl: "/login",
                message: "User is not signed in. Tell them to log in at /login to view personal bookings, wishlist, itineraries, or host revenue."
            };
        } else {
            tasks.push((async () => {
                const [bookings, userDoc, itineraries, hostListings] = await Promise.all([
                    Booking.find({ guest: user._id })
                        .populate("listing", "title location price")
                        .select("listing checkIn checkOut guests totalPrice status refundStatus refundId createdAt")
                        .sort({ createdAt: -1 })
                        .limit(MAX_RESULTS),
                    User.findById(user._id)
                        .populate({
                            path: "wishlist",
                            match: { moderationStatus: PUBLIC_LISTING_MODERATION },
                            select: "title location price"
                        })
                        .select("username role wishlist"),
                    Itinerary.find({ user: user._id })
                        .select("destination days travelMode createdAt")
                        .sort({ createdAt: -1 })
                        .limit(MAX_RESULTS),
                    Listing.find({ owner: user._id }).select("_id title moderationStatus")
                ]);

                let hostSummary = null;
                if (hostListings.length > 0) {
                    const hostListingIds = hostListings.map((l) => l._id);
                    const hostBookings = await Booking.find({ listing: { $in: hostListingIds } })
                        .select("status totalPrice");
                    const confirmed = hostBookings.filter((b) => b.status === "confirmed");
                    hostSummary = {
                        ownedListingsCount: hostListings.length,
                        pendingRequestsCount: hostBookings.filter((b) => b.status === "pending").length,
                        confirmedBookingsCount: confirmed.length,
                        confirmedRevenueInr: confirmed.reduce((sum, b) => sum + Number(b.totalPrice || 0), 0),
                        dashboardUrl: "/host/dashboard"
                    };
                }

                liveContext.personal = {
                    authRequired: false,
                    username: user.username,
                    role: user.role,
                    recentBookings: bookings.map((b) => ({
                        id: b._id.toString(),
                        stayTitle: b.listing ? b.listing.title : "Stay",
                        location: b.listing ? b.listing.location : "",
                        checkIn: formatDate(b.checkIn),
                        checkOut: formatDate(b.checkOut),
                        totalPriceInr: Number(b.totalPrice || 0),
                        status: b.status,
                        refundStatus: b.refundStatus,
                        refundId: b.refundId || null,
                        receiptUrl: `/bookings/${b._id}/receipt`
                    })),
                    wishlist: (userDoc && Array.isArray(userDoc.wishlist) ? userDoc.wishlist : [])
                        .filter(Boolean)
                        .slice(0, MAX_RESULTS)
                        .map((w) => ({
                            id: w._id.toString(),
                            title: w.title,
                            location: w.location,
                            priceInr: Number(w.price || 0),
                            url: `/listings/${w._id}`
                        })),
                    savedItineraries: itineraries.map((it) => ({
                        id: it._id.toString(),
                        destination: it.destination,
                        days: it.days,
                        travelMode: it.travelMode,
                        url: `/itineraries/${it._id}`
                    })),
                    hostSummary
                };
            })());
        }
    }

    // 6. Admin Metrics (strictly guarded by role === "admin")
    if (intents.wantsAdmin && user && user.role === "admin") {
        tasks.push((async () => {
            const [
                totalUsers,
                suspendedUsers,
                totalListings,
                pausedListings,
                pendingRefunds,
                failedItineraryJobs
            ] = await Promise.all([
                User.countDocuments({}),
                User.countDocuments({ status: { $in: ["suspended", "banned"] } }),
                Listing.countDocuments({}),
                Listing.countDocuments({ moderationStatus: { $in: ["paused", "rejected"] } }),
                Booking.countDocuments({ refundStatus: "pending" }),
                ItineraryGenerationJob.countDocuments({ status: "failed" })
            ]);

            liveContext.adminOverview = {
                totalUsers,
                suspendedUsers,
                totalListings,
                pausedListings,
                pendingRefunds,
                failedItineraryJobs,
                consoleUrl: "/admin"
            };
        })());
    }

    await Promise.all(tasks);

    const hasAnySection = Boolean(
        liveContext.currentListing ||
        liveContext.stays ||
        liveContext.roomShares ||
        liveContext.carPools ||
        liveContext.personal ||
        liveContext.adminOverview
    );
    return hasAnySection ? liveContext : null;
}

module.exports = {
    buildLiveChatContext,
    detectIntents,
    extractMaxPrice,
    extractMinGuests,
    extractIsoDateWindow,
    extractListingIdFromPageContext
};
