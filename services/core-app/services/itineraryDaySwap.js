const PLACE_FIELDS = [
    "name",
    "category",
    "description",
    "coordinates",
    "coordinateSource",
    "images",
    "bestTimeOfDay",
    "durationMins",
    "tips",
    "locationName",
    "whyForYou",
    "whatToCarry",
    "imageUrl",
    "imageCredit",
    "imageCreditUrl",
    "directionsUrl",
    "estimatedCostRange",
    "foods",
    "photoSpots",
    "shoppingItems",
    "localFavorites"
];

const SWAP_NOTICE = "This day was changed: route, travel-time, and cost estimates were cleared because they have not been recalculated.";
const TRANSITION_BUFFER_MINS = 20;

function toPlainStop(stop) {
    return typeof stop.toObject === "function" ? stop.toObject() : { ...stop };
}

function formatTime(totalMinutes) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function getStopContent(stop) {
    const content = {};
    for (const field of PLACE_FIELDS) {
        content[field] = stop[field];
    }
    return content;
}

function swapScheduledStopWithOptional(itinerary, { dayNumber, stopOrder, replacementOrder }) {
    const dayPlans = Array.isArray(itinerary.dayPlans) ? itinerary.dayPlans : [];
    const day = dayPlans.find((item) => item.dayNumber === dayNumber);
    if (!day || !Array.isArray(day.stops)) {
        return { ok: false, message: "That itinerary day could not be found." };
    }

    const selected = day.stops.find((stop) => stop.order === stopOrder);
    const replacement = day.stops.find((stop) => stop.order === replacementOrder);
    if (!selected || !replacement) {
        return { ok: false, message: "Choose two places from the same itinerary day." };
    }
    if (selected.optional || !replacement.optional || selected.order === replacement.order) {
        return { ok: false, message: "A scheduled place can only be swapped with an optional place from the same day." };
    }

    const replacementName = String(replacement.name || "").trim().toLocaleLowerCase();
    if (replacementName === String(selected.name || "").trim().toLocaleLowerCase()) {
        return { ok: false, message: "Choose a different optional place to replace this stop." };
    }
    const duplicateActivePlace = dayPlans.some((otherDay) =>
        (Array.isArray(otherDay.stops) ? otherDay.stops : []).some((stop) =>
            stop !== selected &&
            stop !== replacement &&
            !stop.optional &&
            String(stop.name || "").trim().toLocaleLowerCase() === replacementName
        )
    );
    if (duplicateActivePlace) {
        return { ok: false, message: "That optional place is already scheduled elsewhere in this itinerary." };
    }

    const availableTimeMins = Number(day.availableTimeMins) > 0
        ? Number(day.availableTimeMins)
        : Number(itinerary.dailyHours) * 60;
    const selectedContent = getStopContent(toPlainStop(selected));
    const replacementContent = getStopContent(toPlainStop(replacement));
    const candidateStops = day.stops.map((stop) => {
        const plainStop = toPlainStop(stop);
        if (plainStop.order === stopOrder) {
            return { ...replacementContent, order: stopOrder, optional: false };
        }
        if (plainStop.order === replacementOrder) {
            return { ...selectedContent, order: replacementOrder, optional: true };
        }
        return plainStop;
    });

    const scheduledStops = candidateStops
        .filter((stop) => !stop.optional)
        .sort((left, right) => left.order - right.order);
    const visitTimeMins = scheduledStops.reduce(
        (total, stop) => total + (Number(stop.durationMins) || 90),
        0
    );
    const transitionBufferMins = Math.max(0, scheduledStops.length - 1) * TRANSITION_BUFFER_MINS;
    const plannedTimeMins = visitTimeMins + transitionBufferMins;
    if (!Number.isFinite(availableTimeMins) || plannedTimeMins > availableTimeMins) {
        return { ok: false, message: "The replacement does not fit this day's available time window." };
    }

    const [startHour, startMinute] = String(itinerary.dailyStartTime || "09:00").split(":").map(Number);
    let cursor = startHour * 60 + startMinute;
    if (!Number.isInteger(cursor) || cursor < 0 || cursor + plannedTimeMins > 24 * 60) {
        return { ok: false, message: "The replacement would extend this day beyond midnight." };
    }

    scheduledStops.forEach((stop, index) => {
        if (index > 0) {
            cursor += TRANSITION_BUFFER_MINS;
        }
        stop.arrivalTime = formatTime(cursor);
        cursor += Number(stop.durationMins) || 90;
        stop.endTime = formatTime(cursor);
    });
    candidateStops.forEach((stop) => {
        stop.distanceFromPrevKm = 0;
        stop.travelMinsFromPrev = 0;
        if (stop.optional) {
            stop.arrivalTime = "";
            stop.endTime = "";
        }
    });

    day.stops = candidateStops;
    day.availableTimeMins = availableTimeMins;
    day.visitTimeMins = visitTimeMins;
    day.transitionBufferMins = transitionBufferMins;
    day.plannedTimeMins = plannedTimeMins;
    day.workloadPercent = availableTimeMins > 0
        ? Math.round((plannedTimeMins / availableTimeMins) * 100)
        : 0;
    day.averageVisitMins = scheduledStops.length
        ? Math.round(visitTimeMins / scheduledStops.length)
        : 0;
    day.estimatedDistanceKm = 0;
    day.estimatedTravelMins = 0;
    day.estimatedCostRange = null;
    day.costEstimateBasis = "Unavailable after a stop swap; regenerate estimates before travel.";
    day.warnings = [...new Set([...(day.warnings || []), SWAP_NOTICE])];

    itinerary.totalDistanceKm = dayPlans.reduce(
        (total, item) => total + (Number(item.estimatedDistanceKm) || 0),
        0
    );
    itinerary.totalTravelMins = dayPlans.reduce(
        (total, item) => total + (Number(item.estimatedTravelMins) || 0),
        0
    );
    const allScheduledStops = dayPlans.flatMap((item) =>
        (Array.isArray(item.stops) ? item.stops : []).filter((stop) => !stop.optional)
    );
    const totalVisitMins = allScheduledStops.reduce(
        (total, stop) => total + (Number(stop.durationMins) || 90),
        0
    );
    itinerary.averageVisitMins = allScheduledStops.length
        ? Math.round(totalVisitMins / allScheduledStops.length)
        : 0;
    itinerary.warnings = [...new Set([...(itinerary.warnings || []), SWAP_NOTICE])];
    if (itinerary.itineraryCheck) {
        itinerary.itineraryCheck.status = "warnings";
        itinerary.itineraryCheck.allDaysWithinWindow = null;
        itinerary.itineraryCheck.warnings = [
            ...new Set([...(itinerary.itineraryCheck.warnings || []), SWAP_NOTICE])
        ];
    }

    return { ok: true, day, message: "Place swapped within this day. Other itinerary days were not changed." };
}

module.exports = { swapScheduledStopWithOptional };
