from ..state import TravelProfile, compute_day_dates


def build_travel_profile(request, build_day_counts_fn) -> TravelProfile:
    """Requirement Processing Agent: convert form input into a validated TravelProfile."""
    conflicts: list[str] = []
    try:
        day_targets = build_day_counts_fn(request)
    except ValueError as err:
        # Preserve explicit count mode requests and flag schedule conflicts rather than silently dropping stops.
        if request.countMode == "per_day" and request.placesPerDay:
            day_targets = [request.placesPerDay] * request.days
            conflicts.append(str(err))
        elif request.countMode == "total" and request.totalPlaces:
            base, remainder = divmod(request.totalPlaces, request.days)
            day_targets = [base + (1 if d < remainder else 0) for d in range(request.days)]
            conflicts.append(str(err))
        else:
            raise

    return TravelProfile(
        destination=request.destination,
        days=request.days,
        hours_per_day=request.hoursPerDay,
        daily_start_time=request.dailyStartTime,
        travel_mode=request.travelMode,
        pace=request.pace,
        count_mode=request.countMode,
        places_per_day=request.placesPerDay,
        total_places=request.totalPlaces,
        start_date=request.startDate,
        day_dates=compute_day_dates(request.startDate, request.days),
        daily_budget=request.dailyBudget,
        food_preference=request.foodPreference,
        starting_area=request.startingArea,
        interests=list(request.interests or []),
        day_targets=day_targets,
        schedule_conflicts=conflicts,
    )
