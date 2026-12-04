const Listing = require("../models/listing");
const Booking = require("../models/booking");
const RoomSharePool = require("../models/roomShare");
const CarPool = require("../models/carPool");
const TripItinerary = require("../models/itinerary");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const User = require("../models/user");

const PUBLIC_LISTING_FILTER = {
    moderationStatus: { $nin: ["pending", "paused", "rejected"] }
};

const CATEGORY_META = {
    "Rooms": { icon: "fa-bed", label: "Rooms" },
    "Iconic Cities": { icon: "fa-mountain-city", label: "Iconic Cities" },
    "Mountains": { icon: "fa-mountain", label: "Mountains" },
    "Castles": { icon: "fa-fort-awesome", label: "Castles" },
    "Amazing Pools": { icon: "fa-person-swimming", label: "Amazing Pools" },
    "Camping": { icon: "fa-campground", label: "Camping" },
    "Farms": { icon: "fa-cow", label: "Farms" },
    "Arctic": { icon: "fa-snowflake", label: "Arctic" },
    "Mansions": { icon: "fa-landmark", label: "Mansions" },
    "Caves": { icon: "fa-dungeon", label: "Caves" },
    "New": { icon: "fa-sparkles", label: "New" },
    "Play": { icon: "fa-gamepad", label: "Play" },
    "Off-the-grid": { icon: "fa-compass", label: "Off-the-grid" },
    "Creative spaces": { icon: "fa-palette", label: "Creative spaces" },
    "Houseboats": { icon: "fa-ship", label: "Houseboats" },
    "Yurts": { icon: "fa-tent", label: "Yurts" },
    "Casas particulares": { icon: "fa-house-chimney", label: "Casas particulares" }
};

function resolveListingImage(listing) {
    if (listing && listing.image && listing.image.url) {
        return listing.image.url;
    }
    if (listing && Array.isArray(listing.images) && listing.images[0] && listing.images[0].url) {
        return listing.images[0].url;
    }
    return "https://images.unsplash.com/photo-1625244724120-1fd1d34d00f6?auto=format&fit=crop&w=800&q=60";
}

module.exports.renderHomeDashboard = async (req, res) => {
    const now = new Date();

    const [
        totalStays,
        featuredListings,
        categoryCountsRaw,
        openRoomSharesCount,
        recentRoomShares,
        openCarPoolsCount,
        recentCarPools,
        totalItinerariesCount,
        reviewedListings
    ] = await Promise.all([
        Listing.countDocuments(PUBLIC_LISTING_FILTER),
        Listing.find(PUBLIC_LISTING_FILTER)
            .sort({ isFeatured: -1, _id: -1 })
            .limit(6)
            .select("title location country price category image images maxGuests bedrooms reviews isFeatured allowRoomSharing")
            .lean(),
        Listing.aggregate([
            { $match: { ...PUBLIC_LISTING_FILTER, category: { $exists: true, $nin: [null, ""] } } },
            { $group: { _id: "$category", count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
            { $limit: 8 }
        ]),
        RoomSharePool.countDocuments({
            status: { $in: ["open", "locked", "partially_booked"] },
            checkOut: { $gte: now }
        }),
        RoomSharePool.find({
            status: { $in: ["open", "locked", "partially_booked"] },
            checkOut: { $gte: now }
        })
            .sort({ checkIn: 1, createdAt: -1 })
            .limit(3)
            .populate("listing", "title location country image")
            .populate("initiator", "username")
            .lean(),
        CarPool.countDocuments({
            status: "open",
            departureAt: { $gte: now }
        }),
        CarPool.find({
            status: "open",
            departureAt: { $gte: now }
        })
            .sort({ departureAt: 1 })
            .limit(3)
            .populate("driver", "username")
            .lean(),
        TripItinerary.countDocuments({}),
        Listing.find({ ...PUBLIC_LISTING_FILTER, "reviews.0": { $exists: true } })
            .sort({ isFeatured: -1, _id: -1 })
            .limit(6)
            .select("title location country reviews")
            .populate({
                path: "reviews",
                match: { rating: { $gte: 4 }, comment: { $exists: true, $ne: "" } },
                options: { sort: { createdAt: -1 }, limit: 2 },
                populate: { path: "author", select: "username" }
            })
            .lean()
    ]);

    const categoryHighlights = categoryCountsRaw.map((entry) => {
        const meta = CATEGORY_META[entry._id] || { icon: "fa-compass", label: entry._id };
        return {
            name: entry._id,
            label: meta.label,
            icon: meta.icon,
            count: entry.count
        };
    });

    const stays = featuredListings.map((item) => ({
        ...item,
        coverUrl: resolveListingImage(item),
        basePrice: Number(item.price || 0),
        gstTotal: Math.round(Number(item.price || 0) * 1.18),
        reviewCount: Array.isArray(item.reviews) ? item.reviews.length : 0
    }));

    // Extract up to 3 real high-rated reviews from the database for authentic social proof
    const testimonials = [];
    for (const listing of reviewedListings) {
        if (!Array.isArray(listing.reviews)) continue;
        for (const rev of listing.reviews) {
            if (!rev || !rev.comment || !rev.comment.trim()) continue;
            testimonials.push({
                rating: Number(rev.rating || 5),
                comment: rev.comment.trim(),
                authorName: rev.author && rev.author.username ? rev.author.username : "Verified traveler",
                listingTitle: listing.title,
                listingLocation: [listing.location, listing.country].filter(Boolean).join(", "),
                listingId: listing._id
            });
            if (testimonials.length >= 3) break;
        }
        if (testimonials.length >= 3) break;
    }

    let userSummary = null;
    if (req.user) {
        const [myBookingsCount, myItinerariesCount] = await Promise.all([
            Booking.countDocuments({ guest: req.user._id, status: { $in: ["confirmed", "pending"] } }),
            TripItinerary.countDocuments({ user: req.user._id })
        ]);
        userSummary = {
            myBookingsCount,
            myItinerariesCount,
            wishlistCount: Array.isArray(req.user.wishlist) ? req.user.wishlist.length : 0
        };
    }

    res.render("pages/home.ejs", {
        title: "Home",
        stats: {
            totalStays,
            openRoomSharesCount,
            openCarPoolsCount,
            totalItinerariesCount
        },
        featuredStays: stays,
        categoryHighlights,
        recentRoomShares,
        recentCarPools,
        testimonials,
        userSummary
    });
};

module.exports.renderUserDashboard = async (req, res) => {
    const now = new Date();
    const userId = req.user._id;

    const [
        userDoc,
        allBookings,
        myItineraries,
        recentJobs,
        myRoomShares,
        myCarPools,
        myListingsCount
    ] = await Promise.all([
        User.findById(userId)
            .populate({
                path: "wishlist",
                match: PUBLIC_LISTING_FILTER,
                select: "title location country price category image images maxGuests"
            })
            .lean(),
        Booking.find({ guest: userId })
            .sort({ checkIn: -1, createdAt: -1 })
            .populate("listing", "title location country price image images")
            .lean(),
        TripItinerary.find({ user: userId })
            .sort({ updatedAt: -1 })
            .select("destination days pace travelMode totalDistanceKm totalTravelMins startDate updatedAt")
            .lean(),
        ItineraryGenerationJob.find({ user: userId })
            .sort({ createdAt: -1 })
            .limit(3)
            .select("destination days status progressPercent errorMessage itinerary createdAt")
            .lean(),
        RoomSharePool.find({
            $or: [{ initiator: userId }, { "participants.user": userId }]
        })
            .sort({ checkIn: -1, createdAt: -1 })
            .populate("listing", "title location country image")
            .populate("initiator", "username")
            .lean(),
        CarPool.find({
            $or: [{ driver: userId }, { "passengers.user": userId }]
        })
            .sort({ departureAt: -1, createdAt: -1 })
            .populate("driver", "username")
            .lean(),
        Listing.countDocuments({ owner: userId })
    ]);

    const profileUser = userDoc || req.user;
    const savedStays = (profileUser && Array.isArray(profileUser.wishlist) ? profileUser.wishlist : [])
        .filter(Boolean)
        .map((item) => ({
            ...item,
            coverUrl: resolveListingImage(item),
            basePrice: Number(item.price || 0)
        }));

    // Real booking metrics
    const confirmedBookings = allBookings.filter((b) => b.status === "confirmed");
    const pendingBookings = allBookings.filter((b) => b.status === "pending");
    const cancelledBookings = allBookings.filter((b) => b.status === "cancelled");

    const totalConfirmedSpend = confirmedBookings.reduce((sum, b) => sum + Number(b.totalPrice || 0), 0);
    const totalBaseSpend = confirmedBookings.reduce((sum, b) => {
        const base = Number(b.basePrice || 0);
        return sum + (base > 0 ? base : Math.round(Number(b.totalPrice || 0) / 1.18));
    }, 0);
    const totalGstPaid = Math.max(0, totalConfirmedSpend - totalBaseSpend);

    const upcomingBookings = allBookings
        .filter((b) => ["confirmed", "pending"].includes(b.status) && new Date(b.checkOut) >= now)
        .sort((a, b) => new Date(a.checkIn) - new Date(b.checkIn));

    const pastOrCancelledBookings = allBookings
        .filter((b) => b.status === "cancelled" || new Date(b.checkOut) < now);

    const nextTripRaw = upcomingBookings[0] || null;
    let nextTrip = null;
    if (nextTripRaw) {
        const diffDays = Math.ceil((new Date(nextTripRaw.checkIn) - now) / (1000 * 60 * 60 * 24));
        nextTrip = {
            ...nextTripRaw,
            coverUrl: resolveListingImage(nextTripRaw.listing),
            daysUntilCheckIn: Math.max(0, diffDays)
        };
    }

    // Real itinerary metrics
    const totalPlannedDays = myItineraries.reduce((sum, it) => sum + Number(it.days || 0), 0);
    const totalRouteKm = Math.round(
        myItineraries.reduce((sum, it) => sum + Number(it.totalDistanceKm || 0), 0) * 10
    ) / 10;

    // Profile completeness (strictly based on real User schema fields)
    const tp = (profileUser && profileUser.travelProfile) || {};
    const profileChecks = [
        { label: "Verified email", done: Boolean(profileUser && profileUser.emailVerified), href: "/login/otp/request" },
        { label: "Traveler bio", done: Boolean(profileUser && profileUser.bio && profileUser.bio.trim()), href: "/profile#account-settings" },
        { label: "Phone number", done: Boolean(profileUser && profileUser.phone && profileUser.phone.trim()), href: "/profile#account-settings" },
        { label: "Travel interests", done: Array.isArray(tp.interests) && tp.interests.length > 0, href: "/profile#travel-preferences" },
        { label: "Companion style", done: Boolean(tp.travelStyle && tp.sleepSchedule), href: "/profile#travel-preferences" }
    ];
    const completedChecks = profileChecks.filter((c) => c.done).length;
    const profilePercent = Math.round((completedChecks / profileChecks.length) * 100);

    // Real actionable notifications derived strictly from live database state
    const notifications = [];
    if (profileUser && !profileUser.emailVerified) {
        notifications.push({
            tone: "warning",
            icon: "fa-envelope-circle-check",
            title: "Verify your email address",
            detail: "Complete 6-digit OTP verification to unlock full booking and hosting trust badges.",
            actionLabel: "Verify now",
            href: "/login/otp/request"
        });
    }

    for (const pb of pendingBookings) {
        if (pb.expiresAt && new Date(pb.expiresAt) > now) {
            const minsLeft = Math.max(1, Math.ceil((new Date(pb.expiresAt) - now) / 60000));
            notifications.push({
                tone: "danger",
                icon: "fa-clock",
                title: `Pending payment for ${pb.listing ? pb.listing.title : "your stay"}`,
                detail: `30-minute hold lock expires in ~${minsLeft} min. Complete checkout to confirm dates.`,
                actionLabel: "Pay now",
                href: `/bookings/${pb._id}/checkout`
            });
        }
    }

    let pendingApprovalsCount = 0;
    for (const pool of myRoomShares) {
        const isInit = pool.initiator && pool.initiator._id && pool.initiator._id.equals(userId);
        const myPart = Array.isArray(pool.participants)
            ? pool.participants.find((p) => p.user && p.user.equals(userId))
            : null;
        if (["locked", "partially_booked"].includes(pool.status) && myPart && myPart.joinStatus === "accepted" && myPart.paymentStatus === "unpaid") {
            notifications.push({
                tone: "warning",
                icon: "fa-user-group",
                title: `Split payment due: ${pool.listing ? pool.listing.title : (pool.destination || "Room share")}`,
                detail: `Your share is ₹${Number(myPart.amountDue || pool.pricePerPerson || 0).toLocaleString("en-IN")}. Pay before the lock expires.`,
                actionLabel: "Open pool",
                href: `/room-shares/${pool._id}`
            });
        }
        if (isInit && Array.isArray(pool.participants)) {
            const pendingReqs = pool.participants.filter((p) => p.joinStatus === "pending").length;
            if (pendingReqs > 0) {
                pendingApprovalsCount += pendingReqs;
                notifications.push({
                    tone: "info",
                    icon: "fa-user-plus",
                    title: `${pendingReqs} room-share request${pendingReqs === 1 ? "" : "s"} awaiting review`,
                    detail: `${pool.listing ? pool.listing.title : (pool.destination || "Room share pool")}`,
                    actionLabel: "Review",
                    href: `/room-shares/${pool._id}`
                });
            }
        }
    }

    for (const ride of myCarPools) {
        const isDriver = ride.driver && ride.driver._id && ride.driver._id.equals(userId);
        if (isDriver && Array.isArray(ride.passengers)) {
            const pendingPass = ride.passengers.filter((p) => p.status === "pending").length;
            if (pendingPass > 0) {
                pendingApprovalsCount += pendingPass;
                notifications.push({
                    tone: "info",
                    icon: "fa-car-side",
                    title: `${pendingPass} car-pool seat request${pendingPass === 1 ? "" : "s"}`,
                    detail: `${ride.origin} to ${ride.destination}`,
                    actionLabel: "Review",
                    href: `/car-pools/${ride._id}`
                });
            }
        }
    }

    // Recent chronological activity feed merged from real records
    const recentActivity = [];
    for (const b of allBookings.slice(0, 4)) {
        recentActivity.push({
            date: new Date(b.createdAt || b.checkIn),
            icon: "fa-calendar-check",
            tone: b.status === "confirmed" ? "success" : (b.status === "pending" ? "warning" : "muted"),
            title: `Booking ${b.status}: ${b.listing ? b.listing.title : "Stay"}`,
            meta: `₹${Number(b.totalPrice || 0).toLocaleString("en-IN")}`,
            href: "/bookings"
        });
    }
    for (const it of myItineraries.slice(0, 4)) {
        recentActivity.push({
            date: new Date(it.updatedAt || Date.now()),
            icon: "fa-route",
            tone: "primary",
            title: `AI Itinerary: ${it.destination}`,
            meta: `${it.days} day${it.days === 1 ? "" : "s"} · ${it.pace} pace`,
            href: `/itineraries/${it._id}`
        });
    }
    for (const pool of myRoomShares.slice(0, 3)) {
        recentActivity.push({
            date: new Date(pool.createdAt || pool.checkIn),
            icon: "fa-user-group",
            tone: "info",
            title: `Room Share: ${pool.listing ? pool.listing.title : (pool.destination || "Open pool")}`,
            meta: `Status: ${pool.status.replace("_", " ")}`,
            href: `/room-shares/${pool._id}`
        });
    }
    for (const ride of myCarPools.slice(0, 3)) {
        recentActivity.push({
            date: new Date(ride.createdAt || ride.departureAt),
            icon: "fa-car-side",
            tone: "info",
            title: `Car Pool: ${ride.origin} → ${ride.destination}`,
            meta: `${ride.availableSeats} seat${ride.availableSeats === 1 ? "" : "s"} · ${ride.status}`,
            href: `/car-pools/${ride._id}`
        });
    }
    recentActivity.sort((a, b) => b.date - a.date);

    res.render("pages/dashboard.ejs", {
        title: "My Dashboard",
        profileUser,
        bookingStats: {
            total: allBookings.length,
            confirmed: confirmedBookings.length,
            pending: pendingBookings.length,
            cancelled: cancelledBookings.length,
            totalConfirmedSpend,
            totalBaseSpend,
            totalGstPaid
        },
        nextTrip,
        upcomingBookings: upcomingBookings.slice(0, 5),
        pastOrCancelledBookings: pastOrCancelledBookings.slice(0, 5),
        savedStays: savedStays.slice(0, 4),
        totalSavedCount: savedStays.length,
        myItineraries: myItineraries.slice(0, 4),
        itineraryStats: {
            count: myItineraries.length,
            totalPlannedDays,
            totalRouteKm
        },
        recentJobs,
        myRoomShares: myRoomShares.slice(0, 3),
        myCarPools: myCarPools.slice(0, 3),
        socialStats: {
            roomSharesCount: myRoomShares.length,
            carPoolsCount: myCarPools.length,
            pendingApprovalsCount
        },
        profileChecks,
        profilePercent,
        notifications: notifications.slice(0, 5),
        recentActivity: recentActivity.slice(0, 6),
        myListingsCount
    });
};
