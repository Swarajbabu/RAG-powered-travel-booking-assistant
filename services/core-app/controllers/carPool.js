const mongoose = require("mongoose");
const CarPool = require("../models/carPool");
const ExpressError = require("../utils/ExpressError");

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getPassenger(trip, userId) {
    return trip.passengers.find((passenger) => {
        const passengerId = passenger.user && (passenger.user._id || passenger.user);
        return passengerId && passengerId.equals(userId);
    });
}

function canAccessChat(trip, userId) {
    return trip.driver._id.equals(userId) || trip.passengers.some(
        (passenger) => {
            const passengerId = passenger.user && (passenger.user._id || passenger.user);
            return passengerId && passengerId.equals(userId) && ["pending", "accepted"].includes(passenger.status);
        }
    );
}

module.exports.listCarPools = async (req, res) => {
    const filters = {
        origin: String(req.query.origin || "").trim().slice(0, 100),
        destination: String(req.query.destination || "").trim().slice(0, 100),
        date: String(req.query.date || "").trim()
    };
    const query = { status: "open", departureAt: { $gte: new Date() } };

    if (filters.origin) query.origin = new RegExp(escapeRegex(filters.origin), "i");
    if (filters.destination) query.destination = new RegExp(escapeRegex(filters.destination), "i");
    if (/^\d{4}-\d{2}-\d{2}$/.test(filters.date)) {
        const start = new Date(`${filters.date}T00:00:00.000Z`);
        if (!Number.isNaN(start.getTime())) {
            const end = new Date(start);
            end.setUTCDate(end.getUTCDate() + 1);
            query.departureAt = { $gte: start, $lt: end };
        }
    }

    const trips = await CarPool.find(query)
        .sort({ departureAt: 1 })
        .limit(60)
        .populate("driver", "username emailVerified")
        .lean();

    res.render("carPools/index.ejs", {
        trips,
        filters,
        title: "Car pools"
    });
};

module.exports.renderCreateTrip = (req, res) => {
    res.render("carPools/new.ejs", { title: "Post a car-pool trip" });
};

module.exports.createTrip = async (req, res) => {
    const payload = req.body.trip;
    const trip = await CarPool.create({
        ...payload,
        driver: req.user._id,
        departureAt: new Date(payload.departureAt)
    });

    req.flash("success", "Your trip is posted. Travellers can now request a seat.");
    res.redirect(`/car-pools/${trip._id}`);
};

function buildTripStateHash(trip) {
    const passengersFingerprint = (trip.passengers || []).map((passenger) => {
        const pId = passenger.user && passenger.user._id ? passenger.user._id.toString() : (passenger.user ? passenger.user.toString() : "");
        return `${pId}:${passenger.status}:${passenger.contactSharedAt ? 1 : 0}`;
    }).join("|");
    return [
        trip.status,
        Number(trip.availableSeats || 0),
        trip.driverContactSharedAt ? 1 : 0,
        passengersFingerprint
    ].join("::");
}

module.exports.showTrip = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.tripId)) {
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    const trip = await CarPool.findById(req.params.tripId)
        .populate("driver", "username email phone emailVerified")
        .populate("passengers.user", "username email phone emailVerified")
        .populate("messages.sender", "username");
    if (!trip) throw new ExpressError(404, "Car-pool trip not found.");

    const isDriver = Boolean(req.user && trip.driver._id.equals(req.user._id));
    const currentPassenger = req.user ? getPassenger(trip, req.user._id) : null;
    const isMember = isDriver || Boolean(
        currentPassenger && ["pending", "accepted"].includes(currentPassenger.status)
    );
    const tripStateHash = buildTripStateHash(trip);

    res.render("carPools/show.ejs", {
        trip,
        isDriver,
        isMember,
        currentPassenger,
        tripStateHash,
        title: `${trip.origin} to ${trip.destination}`
    });
};

function hasSeatFor(statuses) {
    const matchingPassengers = {
        $filter: {
            input: { $ifNull: ["$passengers", []] },
            as: "passenger",
            cond: { $in: ["$$passenger.status", statuses] }
        }
    };
    return { $lt: [{ $size: matchingPassengers }, "$availableSeats"] };
}

module.exports.requestJoin = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.tripId)) {
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    const trip = await CarPool.findById(req.params.tripId).select("driver passengers status departureAt");
    if (!trip) throw new ExpressError(404, "Car-pool trip not found.");
    const redirect = `/car-pools/${trip._id}`;
    if (trip.status !== "open" || trip.departureAt <= new Date()) {
        req.flash("error", "This trip is no longer accepting seat requests.");
        return res.redirect(redirect);
    }
    if (trip.driver.equals(req.user._id)) {
        req.flash("error", "You cannot request a seat on your own trip.");
        return res.redirect(redirect);
    }

    const existing = trip.passengers.find((passenger) => passenger.user.equals(req.user._id));
    if (existing && existing.status !== "rejected") {
        req.flash("error", "You already have an active request for this trip.");
        return res.redirect(redirect);
    }

    const filter = {
        _id: trip._id,
        status: "open",
        departureAt: { $gt: new Date() },
        $expr: hasSeatFor(["pending", "accepted"])
    };
    const requestMessage = req.body.requestMessage || "";
    let update;
    if (existing) {
        filter.passengers = { $elemMatch: { _id: existing._id, status: "rejected" } };
        update = {
            $set: {
                "passengers.$.status": "pending",
                "passengers.$.requestMessage": requestMessage,
                "passengers.$.requestedAt": new Date(),
                "passengers.$.contactSharedAt": null
            }
        };
    } else {
        filter["passengers.user"] = { $ne: req.user._id };
        update = { $push: { passengers: { user: req.user._id, requestMessage } } };
    }

    const changed = await CarPool.updateOne(filter, update, { runValidators: true });
    if (changed.modifiedCount === 0) {
        req.flash("error", "No seat is available or your request has already changed.");
    } else {
        req.flash("success", "Seat request sent. You can chat with the driver while they review it.");
    }
    res.redirect(redirect);
};

module.exports.updatePassengerStatus = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.tripId) || !mongoose.isValidObjectId(req.params.passengerId)) {
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    const trip = await CarPool.findById(req.params.tripId).select("driver");
    if (!trip) throw new ExpressError(404, "Car-pool trip not found.");
    const redirect = `/car-pools/${trip._id}`;
    if (!trip.driver.equals(req.user._id)) {
        req.flash("error", "Only the driver can review seat requests.");
        return res.redirect(redirect);
    }

    const { passengerId } = req.params;
    const { status } = req.body;
    const filter = {
        _id: trip._id,
        driver: req.user._id,
        status: "open",
        departureAt: { $gt: new Date() },
        passengers: { $elemMatch: { _id: passengerId, status: "pending" } }
    };
    const fields = { "passengers.$.status": status };
    if (status === "accepted") filter.$expr = hasSeatFor(["accepted"]);
    if (status === "rejected") fields["passengers.$.contactSharedAt"] = null;

    const changed = await CarPool.updateOne(filter, { $set: fields }, { runValidators: true });
    if (changed.modifiedCount === 0) {
        req.flash("error", "That seat request could not be updated.");
    } else {
        req.flash("success", `Seat request ${status}.`);
    }
    res.redirect(redirect);
};

module.exports.postMessage = async (req, res) => {
    const wantsJson = Boolean(req.xhr || req.is("json") || (req.headers.accept && req.headers.accept.includes("application/json")));
    if (!mongoose.isValidObjectId(req.params.tripId)) {
        if (wantsJson) return res.status(404).json({ error: "Car-pool trip not found." });
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    const trip = await CarPool.findById(req.params.tripId).populate("driver", "_id");
    if (!trip) {
        if (wantsJson) return res.status(404).json({ error: "Car-pool trip not found." });
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    if (!canAccessChat(trip, req.user._id)) {
        if (wantsJson) return res.status(403).json({ error: "Request a seat before using trip chat." });
        req.flash("error", "Request a seat before using trip chat.");
        return res.redirect(`/car-pools/${trip._id}`);
    }

    const cleanMessage = typeof req.body.message === "string" ? req.body.message.trim().slice(0, 500) : "";
    if (!cleanMessage) {
        if (wantsJson) return res.status(400).json({ error: "Please enter a message." });
        req.flash("error", "Please enter a message.");
        return res.redirect(`/car-pools/${trip._id}#trip-chat`);
    }

    trip.messages.push({ sender: req.user._id, text: cleanMessage });
    await trip.save();

    if (wantsJson) {
        const added = trip.messages[trip.messages.length - 1];
        return res.status(201).json({
            success: true,
            message: {
                _id: added._id,
                sender: req.user.username,
                text: added.text,
                createdAt: added.createdAt
            }
        });
    }
    res.redirect(`/car-pools/${trip._id}#trip-chat`);
};

module.exports.syncTripStateJson = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.tripId)) {
        return res.status(404).json({ error: "Car-pool trip not found." });
    }
    const trip = await CarPool.findById(req.params.tripId)
        .populate("driver", "_id username")
        .populate("messages.sender", "username");
    if (!trip) {
        return res.status(404).json({ error: "Car-pool trip not found." });
    }

    const canChat = Boolean(req.user && canAccessChat(trip, req.user._id));
    const formattedMessages = canChat
        ? (trip.messages || []).map((m) => ({
            _id: m._id,
            sender: m.sender ? m.sender.username : "member",
            text: m.text,
            createdAt: m.createdAt
        }))
        : [];

    res.set("Cache-Control", "no-store");
    return res.json({
        tripId: trip._id,
        status: trip.status,
        stateHash: buildTripStateHash(trip),
        canChat,
        messages: formattedMessages
    });
};

module.exports.setContactSharing = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.tripId)) {
        throw new ExpressError(404, "Car-pool trip not found.");
    }
    const trip = await CarPool.findById(req.params.tripId);
    if (!trip) throw new ExpressError(404, "Car-pool trip not found.");
    const shouldShare = req.body.shareContact === true || req.body.shareContact === "true";

    if (trip.driver.equals(req.user._id)) {
        trip.driverContactSharedAt = shouldShare ? new Date() : null;
    } else {
        const passenger = trip.passengers.find((item) => item.user.equals(req.user._id));
        if (!passenger || passenger.status !== "accepted") {
            req.flash("error", "Only accepted passengers can exchange contact details.");
            return res.redirect(`/car-pools/${trip._id}`);
        }
        passenger.contactSharedAt = shouldShare ? new Date() : null;
    }

    await trip.save();
    req.flash("success", shouldShare ? "Your contact-sharing preference was saved." : "Your contact details are no longer shared.");
    res.redirect(`/car-pools/${trip._id}`);
};

module.exports.clearAllCarPools = async (req, res) => {
    try {
        const result = await CarPool.deleteMany({});
        req.flash("success", `All carpooling data has been cleared (${result.deletedCount} record(s) removed).`);
    } catch (err) {
        req.flash("error", "Unable to clear carpooling data. Please try again.");
    }
    return res.redirect("/car-pools");
};
