import asyncio
import json
from itertools import groupby
from time import perf_counter
from typing import Any, Awaitable, Callable, Literal

import httpx
from pydantic import BaseModel, Field, ValidationError

from .config import MAP_TOKEN
from .dedupe_and_validate import detect_global_duplicates, validate_final_itinerary
from .media import (
    PLACEHOLDER_IMAGE_URL,
    build_directions_url,
    placeholder_image,
    resolve_image,
)
from .state import (
    CandidatePlace,
    OrchestratorState,
    ResearchTaskState,
    TravelProfile,
    compute_day_dates,
    haversine_km,
    normalize_entity_key,
    normalize_image_key,
)


WORKER_POOL_CONCURRENCY = 3
GROQ_CALL_CONCURRENCY = 2
MEDIA_CONCURRENCY = 10
MEDIA_STAGE_TIMEOUT_SECONDS = 22.0
MAX_IMAGE_LOOKUPS_PER_PLAN = 160
TRANSITION_BUFFER_MINS = 20


class CostRange(BaseModel):
    lowInr: int = Field(ge=0, le=1000000)
    highInr: int = Field(ge=0, le=1000000)


class DiscoveryCandidate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    category: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=600)
    bestTimeOfDay: Literal["morning", "afternoon", "evening", "any"] = "any"
    durationMins: int = Field(default=90, ge=15, le=480)
    nearbyArea: str = Field(default="", max_length=160)
    openingHoursHint: str = Field(default="", max_length=160)
    tips: str = Field(default="", max_length=400)
    estimatedCostRange: CostRange


class RecommendationIdea(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    locationName: str = Field(default="", max_length=160)


class ExtraCategoryGroup(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    items: list[RecommendationIdea] = Field(default_factory=list, max_length=2)


class PlaceResearchPayload(BaseModel):
    detailedDescription: str = Field(default="", max_length=800)
    address: str = Field(default="", max_length=220)
    openingHours: str = Field(default="", max_length=160)
    facilities: list[str] = Field(default_factory=list, max_length=6)
    nearbyAttractions: list[str] = Field(default_factory=list, max_length=5)
    whyForYou: str = Field(default="", max_length=400)
    whatToCarry: list[str] = Field(default_factory=list, max_length=6)
    tips: str = Field(default="", max_length=400)
    foods: list[RecommendationIdea] = Field(min_length=2, max_length=3)
    photoSpots: list[RecommendationIdea] = Field(min_length=1, max_length=3)
    shoppingItems: list[RecommendationIdea] = Field(min_length=1, max_length=3)
    activities: list[RecommendationIdea] = Field(default_factory=list, max_length=3)
    extraCategories: list[ExtraCategoryGroup] = Field(default_factory=list, max_length=2)
    estimatedCostRange: CostRange


class MealIdea(BaseModel):
    dayNumber: int = Field(ge=1, le=7)
    mealPeriod: Literal["breakfast", "lunch", "dinner"]
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    locationName: str = Field(default="", max_length=160)
    estimatedCostRange: CostRange


def build_travel_profile(request, build_day_counts_fn) -> TravelProfile:
    """Agent 1: Requirement Processing Agent — convert form input to a validated profile."""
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


def _score_candidate(candidate: CandidatePlace, profile: TravelProfile, start_coords: list[float] | None) -> float:
    score = float(candidate.popularity_score)
    interests_lower = {i.casefold() for i in profile.interests}
    cat_lower = candidate.category.casefold()
    desc_lower = f"{candidate.name} {candidate.category} {candidate.description}".casefold()

    if interests_lower:
        if any(interest in desc_lower or interest in cat_lower for interest in interests_lower):
            score += 2.0
    if profile.daily_budget is not None and candidate.entry_fee_high_inr > profile.daily_budget * 0.65:
        score -= 1.0
    if profile.starting_area and profile.starting_area.casefold() in desc_lower:
        score += 1.2
    if start_coords and candidate.coordinates:
        dist = haversine_km(start_coords, candidate.coordinates)
        if dist is not None:
            score += max(0.0, 1.0 - dist / 25.0)
    return score


def _cluster_places_by_day(
    selected: list[CandidatePlace],
    day_targets: list[int],
    start_coords: list[float] | None,
) -> list[list[CandidatePlace]]:
    """Order selected stops spatially per day using nearest-neighbor clustering to limit backtracking."""
    remaining = list(selected)
    days_out: list[list[CandidatePlace]] = []
    time_rank = {"morning": 0, "afternoon": 1, "any": 2, "evening": 3}

    for day_idx, target_count in enumerate(day_targets):
        if target_count <= 0 or not remaining:
            days_out.append([])
            continue
        day_list: list[CandidatePlace] = []
        anchor_coord = tuple(start_coords) if day_idx == 0 and start_coords else None

        # Seed the day cleanly with nearest place to anchor (or top scoring remaining candidate)
        if anchor_coord:
            with_dist = [
                (haversine_km(anchor_coord, c.coordinates) if c.coordinates else 9999.0, idx, c)
                for idx, c in enumerate(remaining)
            ]
            with_dist.sort(key=lambda item: item[0])
            day_list.append(remaining.pop(with_dist[0][1]))
        else:
            day_list.append(remaining.pop(0))

        while len(day_list) < target_count and remaining:
            prev_coord = day_list[-1].coordinates
            if prev_coord:
                best_idx = min(
                    range(len(remaining)),
                    key=lambda idx: (
                        haversine_km(prev_coord, remaining[idx].coordinates)
                        if remaining[idx].coordinates
                        else 999.0
                    ),
                )
            else:
                best_idx = 0
            day_list.append(remaining.pop(best_idx))

        # Subtle time-of-day ordering when morning/evening hints differ sharply
        day_list.sort(key=lambda item: time_rank.get(item.best_time_of_day, 2))
        days_out.append(day_list)
    return days_out


async def emit_progress(
    callback: Callable[[dict], Awaitable[None]] | None,
    stage: str,
    status: str,
    progress_percent: int,
    message: str,
    duration_ms: int | None = None,
    orchestration: dict[str, Any] | None = None,
) -> None:
    if callback is None:
        return
    payload: dict[str, Any] = {
        "stage": stage,
        "status": status,
        "progressPercent": progress_percent,
        "message": message,
    }
    if duration_ms is not None:
        payload["durationMs"] = duration_ms
    if orchestration is not None:
        payload["orchestration"] = orchestration
    await callback(payload)


def _format_candidate_to_attraction(candidate: CandidatePlace, planner_mod):
    return planner_mod.Attraction(
        name=candidate.name,
        category=candidate.category,
        description=candidate.description,
        bestTimeOfDay=candidate.best_time_of_day,
        durationMins=candidate.estimated_duration_mins,
        tips=candidate.tips,
        estimatedCostRange=planner_mod.CostRange(
            lowInr=candidate.entry_fee_low_inr,
            highInr=max(candidate.entry_fee_low_inr, candidate.entry_fee_high_inr),
        ),
    )


async def run_multi_agent_itinerary(
    request,
    planner_mod,
    progress_callback: Callable[[dict], Awaitable[None]] | None = None,
) -> dict[str, Any]:
    """Central Stateful Orchestrator executing Discovery -> Selection -> Parallel Workers -> Image/Dedupe -> Validation."""
    run_started = perf_counter()
    progress_lock = asyncio.Lock()
    highest_progress = 0

    async def report_stage_progress(
        stage: str,
        status: str,
        progress_percent: int,
        message: str,
        duration_ms: int | None = None,
        orchestration: dict[str, Any] | None = None,
    ) -> None:
        nonlocal highest_progress
        if progress_callback is None:
            return
        async with progress_lock:
            highest_progress = max(highest_progress, progress_percent)
            await emit_progress(
                progress_callback,
                stage,
                status,
                highest_progress,
                message,
                duration_ms=duration_ms,
                orchestration=orchestration,
            )

    def build_worker_agents(counters: dict[str, Any], phase_prefix: str = "Researching") -> list[dict[str, str]]:
        agents = []
        for worker in counters.get("activeWorkers", []):
            worker_label = str(worker.get("workerId", "worker")).replace("-", " ").title()
            action_verb = "Retrying" if worker.get("status") == "retrying" else phase_prefix
            agents.append({
                "id": str(worker.get("workerId", "worker")),
                "name": f"Place Research {worker_label}",
                "detail": f"{action_verb} {worker.get('placeName', 'place')} (Day {worker.get('dayNumber', 1)})",
                "status": str(worker.get("status", "running")),
            })
        return agents

    # ── Agent 1: User Requirement Processing Agent ──
    profile = build_travel_profile(request, planner_mod.build_day_counts)
    total_stops_needed = sum(profile.day_targets)
    state = OrchestratorState(profile=profile)
    state.agent_trace.append({
        "stage": "validate_request",
        "status": "completed",
        "source": "core",
        "durationMs": 0,
        "message": "Processed user form submission into structured travel profile.",
    })
    state.snapshot_checkpoint("requirement_processing", 0, f"Target {total_stops_needed} stops over {profile.days} days.")
    await report_stage_progress(
        "request_validation",
        "completed",
        5,
        "Trip details passed requirement agent validation.",
        orchestration={
            "phaseLabel": "Processing trip requirements",
            "activeAgents": [{
                "id": "requirement_agent",
                "name": "Requirement Processing Agent",
                "detail": f"Validated {profile.days}-day profile ({total_stops_needed} stops)",
                "status": "completed",
            }],
            **state.task_counters(),
        },
    )

    request_json = json.dumps({
        "destination": profile.destination,
        "days": profile.days,
        "hoursPerDay": profile.hours_per_day,
        "dailyStartTime": profile.daily_start_time,
        "travelMode": profile.travel_mode,
        "pace": profile.pace,
        "countMode": profile.count_mode,
        "interests": profile.interests,
        "dailyBudget": profile.daily_budget,
        "foodPreference": profile.food_preference,
        "startingArea": profile.starting_area,
        "startDate": profile.start_date.isoformat() if profile.start_date else None,
        "dayDates": profile.day_dates,
    }, ensure_ascii=True)

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=45.0, write=20.0, pool=10.0)
    ) as client:
        # ── Agent 2: Destination Discovery Agent + Meals Agent ──
        discovery_started = perf_counter()
        candidate_count = max(10, min(40, total_stops_needed + max(4, total_stops_needed // 3)))
        meal_periods = ["breakfast", "lunch", "dinner"]
        await report_stage_progress(
            "place_meal_recommendations",
            "running",
            12,
            f"Discovering diverse attractions across {profile.destination}…",
            orchestration={
                "phaseLabel": "Discovering places & meals",
                "activeAgents": [
                    {
                        "id": "discovery_agent",
                        "name": "Destination Discovery Agent",
                        "detail": f"Finding attractions in {profile.destination}",
                        "status": "running",
                    },
                    {
                        "id": "meals_agent",
                        "name": "Meals Recommendation Agent",
                        "detail": f"Planning {profile.days * len(meal_periods)} daily meals",
                        "status": "running",
                    },
                ],
                **state.task_counters(),
            },
        )

        async def discover_candidates(exclude_list: list[str] | None = None, count_override: int | None = None) -> list[CandidatePlace]:
            target_n = count_override or candidate_count
            extra_note = (
                f" Avoid duplicating these already-used places: {', '.join(exclude_list)}."
                if exclude_list else ""
            )
            raw_candidates = await planner_mod._call_agent(
                client,
                "discovery",
                "You are the Destination Discovery Agent. Discover a broad, diverse list of genuine attractions, "
                "landmarks, heritage sites, parks/beaches/nature areas, local markets, food streets, viewpoints, "
                "cultural sites, adventure spots, and hidden gems matching the user's interests. "
                "Do not repeat any attraction. Use canonical searchable names and include realistic durationMins, "
                "nearbyArea, openingHoursHint (without inventing exact unverified schedules), tips, and estimatedCostRange in INR."
                + extra_note,
                request_json,
                target_n,
                DiscoveryCandidate,
            )
            parsed_candidates = planner_mod._parse_agent_items(
                "discovery",
                raw_candidates,
                target_n,
                DiscoveryCandidate,
            )
            geo_sem = asyncio.Semaphore(8)
            coords_list = (
                list(await asyncio.gather(*(
                    planner_mod._geocode(client, c.name, profile.destination, geo_sem)
                    for c in parsed_candidates
                )))
                if planner_mod.MAP_TOKEN
                else [None for _ in parsed_candidates]
            )
            deduped: list[CandidatePlace] = []
            seen_keys: set[str] = set()
            for idx, (cand, coords) in enumerate(zip(parsed_candidates, coords_list), start=1):
                key = normalize_entity_key(cand.name)
                if not key or key in seen_keys:
                    continue
                if coords and any(
                    prev.coordinates
                    and (d := haversine_km(coords, prev.coordinates)) is not None
                    and d < 0.08
                    and (set(key.split()) & set(normalize_entity_key(prev.name).split()))
                    for prev in deduped
                ):
                    continue
                seen_keys.add(key)
                deduped.append(CandidatePlace(
                    place_id=f"cand_{idx}_{key.replace(' ', '_')[:32]}",
                    name=cand.name,
                    category=cand.category,
                    description=cand.description,
                    address=cand.nearbyArea or profile.destination,
                    coordinates=tuple(coords) if coords else None,
                    coordinate_source="mapbox_geocoding" if coords else None,
                    opening_hours=cand.openingHoursHint,
                    best_time_of_day=cand.bestTimeOfDay,
                    estimated_duration_mins=cand.durationMins,
                    entry_fee_low_inr=cand.estimatedCostRange.lowInr,
                    entry_fee_high_inr=cand.estimatedCostRange.highInr,
                    tips=cand.tips,
                    popularity_score=max(0.4, 1.0 - (idx * 0.02)),
                    source_provider="mapbox+groq" if coords else "groq",
                ))
            return deduped

        discovery_task = discover_candidates()
        meal_task = planner_mod._call_agent(
            client,
            "meals",
            "Suggest one distinct meal idea per requested day and mealPeriod (breakfast, lunch, dinner). "
            "Respect any foodPreference without making medical or allergy guarantees. Avoid repeating meal places across days.",
            request_json,
            profile.days * len(meal_periods),
            MealIdea,
        )
        discovered_candidates, raw_meals = await asyncio.gather(discovery_task, meal_task)
        discovery_ms = round((perf_counter() - discovery_started) * 1000)

        if len(discovered_candidates) < total_stops_needed:
            extra_needed = total_stops_needed - len(discovered_candidates) + 2
            extra = await discover_candidates(
                exclude_list=[c.name for c in discovered_candidates],
                count_override=extra_needed,
            )
            existing_keys = {normalize_entity_key(c.name) for c in discovered_candidates}
            for cand in extra:
                if normalize_entity_key(cand.name) not in existing_keys:
                    discovered_candidates.append(cand)
                    existing_keys.add(normalize_entity_key(cand.name))

        if len(discovered_candidates) < total_stops_needed:
            raise planner_mod.PlannerOutputError(
                "The destination discovery agent returned fewer unique places than requested."
            )

        state.candidates = discovered_candidates
        state.agent_trace.append({
            "stage": "destination_discovery",
            "status": "completed",
            "source": "orchestrator",
            "durationMs": discovery_ms,
            "message": f"Discovered and deduplicated {len(state.candidates)} candidate places in {profile.destination}.",
        })

        parsed_meals = planner_mod._parse_agent_items(
            "meals", raw_meals, profile.days * len(meal_periods), MealIdea
        )
        meals_by_day: dict[int, list[MealIdea]] = {d: [] for d in range(1, profile.days + 1)}
        seen_slots: set[tuple[int, str]] = set()
        for meal in parsed_meals:
            slot = (meal.dayNumber, meal.mealPeriod)
            if meal.dayNumber not in meals_by_day or slot in seen_slots:
                raise planner_mod.PlannerOutputError(
                    "The meals recommendation agent returned duplicate or out-of-range meal periods."
                )
            seen_slots.add(slot)
            meals_by_day[meal.dayNumber].append(meal)
        for day_list in meals_by_day.values():
            day_list.sort(key=lambda m: meal_periods.index(m.mealPeriod))

        # ── Agent 3: Intelligent Selection & Spatial Clustering ──
        start_coords = (
            await planner_mod._geocode(
                client,
                profile.starting_area or profile.destination,
                profile.destination,
                asyncio.Semaphore(2),
            )
            if planner_mod.MAP_TOKEN
            else None
        )
        ranked = sorted(
            state.candidates,
            key=lambda cand: _score_candidate(cand, profile, start_coords),
            reverse=True,
        )
        state.selected_places = ranked[:total_stops_needed]
        day_candidate_groups = _cluster_places_by_day(
            state.selected_places, profile.day_targets, start_coords
        )
        state.snapshot_checkpoint(
            "itinerary_selection",
            round((perf_counter() - run_started) * 1000),
            f"Selected {len(state.selected_places)} places across {profile.days} days.",
        )

        state.agent_trace.append({
            "stage": "attraction_recommendations",
            "status": "completed",
            "source": "groq",
            "durationMs": discovery_ms,
            "message": f"Selected {len(state.selected_places)} optimal places from {len(state.candidates)} discovered candidates.",
        })
        state.agent_trace.append({
            "stage": "meal_recommendations",
            "status": "completed",
            "source": "groq",
            "durationMs": discovery_ms,
            "message": f"Generated {len(parsed_meals)} meal suggestions across {profile.days} days.",
        })
        await report_stage_progress(
            "place_meal_recommendations",
            "running",
            16,
            f"Selected {len(state.selected_places)} stops; launching parallel research workers…",
            orchestration={
                "phaseLabel": "Spatial selection complete · Starting place workers",
                "activeAgents": [
                    {
                        "id": "selection_agent",
                        "name": "Selection & Clustering Agent",
                        "detail": f"Selected & clustered {len(state.selected_places)} stops across {profile.days} days",
                        "status": "completed",
                    },
                    {
                        "id": "research_pool",
                        "name": "Place Research Worker Pool",
                        "detail": f"Queued {len(state.selected_places)} places across {min(WORKER_POOL_CONCURRENCY, max(1, len(state.selected_places)))} workers",
                        "status": "running",
                    },
                ],
                **state.task_counters(),
            },
        )

        # Create dynamic independent Place Research Tasks (1 per selected stop, 1..N)
        ordered_candidates: list[tuple[int, int, CandidatePlace]] = []
        for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
            for order_idx, cand in enumerate(day_cands, start=1):
                ordered_candidates.append((day_idx, order_idx, cand))
                task_id = f"research_d{day_idx}_s{order_idx}_{cand.place_id}"
                state.research_tasks[task_id] = ResearchTaskState(
                    task_id=task_id,
                    place_id=cand.place_id,
                    place_name=cand.name,
                    day_number=day_idx,
                    order=order_idx,
                    coordinates=cand.coordinates,
                    nearby_context=cand.address or profile.destination,
                    visit_time=cand.best_time_of_day,
                    available_duration_mins=cand.estimated_duration_mins,
                    interests=profile.interests,
                )

        groq_sem = asyncio.Semaphore(GROQ_CALL_CONCURRENCY)

        # ── Step 4 & 5: Dynamic Place Research Orchestrator (Worker Pool) ──
        async def research_single_place(task: ResearchTaskState, worker_id: str, exclude_names: list[str] | None = None) -> None:
            task.worker_id = worker_id
            task.status = "retrying" if task.retry_count > 0 else "running"
            task_context = json.dumps({
                "destination": profile.destination,
                "startingArea": profile.starting_area,
                "placeName": task.place_name,
                "nearbyContext": task.nearby_context,
                "dayNumber": task.day_number,
                "bestTimeOfDay": task.visit_time,
                "interests": profile.interests,
                "foodPreference": profile.food_preference,
                "dailyBudget": profile.daily_budget,
                "excludeAlreadyRecommendedNames": exclude_names or [],
            }, ensure_ascii=True)
            last_error = ""
            while task.retry_count <= state.max_worker_retries:
                try:
                    async with groq_sem:
                        raw = await planner_mod._call_agent(
                            client,
                            "place_research",
                            "Research THIS single place independently. Provide accurate overview (detailedDescription), "
                            "nearby street/neighborhood address, general openingHours note (state 'Verify locally' rather than inventing exact hours), "
                            "facilities, nearbyAttractions, whyForYou, whatToCarry, tips, estimatedCostRange in INR, "
                            "2-3 distinct local food options respecting any foodPreference, 1-3 photography spots, "
                            "1-3 distinct shopping items/markets, 1-3 activities/experiences matching interests, and optional relevant extraCategories. "
                            "CRITICAL: Never reuse any item name listed in excludeAlreadyRecommendedNames.",
                            task_context,
                            1,
                            PlaceResearchPayload,
                        )
                    validated = PlaceResearchPayload.model_validate(raw[0])
                    task.result = validated.model_dump()
                    task.status = "completed"
                    task.error_reason = ""
                    return
                except Exception as exc:  # isolate individual worker failure without aborting siblings
                    last_error = str(exc)
                    task.retry_count += 1
                    task.error_reason = last_error
                    if task.retry_count <= state.max_worker_retries and ("429" in last_error or "503" in last_error):
                        await asyncio.sleep(1.5 * task.retry_count)
            task.status = "failed"

        async def run_worker_pool(task_ids: list[str], exclude_names: list[str] | None = None) -> None:
            queue: asyncio.Queue[str] = asyncio.Queue()
            for tid in task_ids:
                queue.put_nowait(tid)
            total_tasks = len(state.research_tasks)

            async def worker_loop(worker_idx: int) -> None:
                worker_id = f"worker-{worker_idx}"
                while not queue.empty():
                    try:
                        tid = queue.get_nowait()
                    except asyncio.QueueEmpty:
                        return
                    task = state.research_tasks[tid]
                    task.worker_id = worker_id
                    task.status = "retrying" if task.retry_count > 0 else "running"
                    start_counters = state.task_counters()
                    start_agents = build_worker_agents(start_counters)
                    await report_stage_progress(
                        "place_meal_recommendations",
                        "running",
                        min(42, 16 + round((start_counters["completedPlaces"] / max(1, total_tasks)) * 24)),
                        f"Researching Place {task.order} (Day {task.day_number}): {task.place_name}",
                        orchestration={
                            "phaseLabel": f"Researching {task.place_name}",
                            "activeAgents": start_agents,
                            **start_counters,
                        },
                    )
                    await research_single_place(task, worker_id, exclude_names=exclude_names)
                    done_counters = state.task_counters()
                    done_agents = build_worker_agents(done_counters) or [{
                        "id": worker_id,
                        "name": f"Place Research {worker_id.replace('-', ' ').title()}",
                        "detail": f"Finished {task.place_name} ({done_counters['completedPlaces']}/{done_counters['totalPlaces']})",
                        "status": "completed" if task.status == "completed" else task.status,
                    }]
                    await report_stage_progress(
                        "place_meal_recommendations",
                        "running",
                        min(43, 17 + round((done_counters["completedPlaces"] / max(1, total_tasks)) * 25)),
                        f"Researched {done_counters['completedPlaces']} of {done_counters['totalPlaces']} places",
                        orchestration={
                            "phaseLabel": f"Researched {done_counters['completedPlaces']} / {done_counters['totalPlaces']} places",
                            "activeAgents": done_agents,
                            **done_counters,
                        },
                    )
                    queue.task_done()

            num_workers = min(WORKER_POOL_CONCURRENCY, max(1, len(task_ids)))
            await asyncio.gather(*(worker_loop(idx + 1) for idx in range(num_workers)))

        await run_worker_pool(list(state.research_tasks.keys()))
        research_ms = round((perf_counter() - discovery_started) * 1000)
        counters_after_research = state.task_counters()
        state.snapshot_checkpoint(
            "place_research",
            research_ms,
            f"Completed {counters_after_research['completedPlaces']}/{counters_after_research['totalPlaces']} place research tasks.",
        )
        await report_stage_progress(
            "place_meal_recommendations",
            "partial" if counters_after_research["failedPlaces"] else "completed",
            44,
            f"Researched {counters_after_research['completedPlaces']} of {counters_after_research['totalPlaces']} selected places.",
            research_ms,
            orchestration={
                "phaseLabel": "Completed independent place research",
                "activeAgents": [{
                    "id": "research_pool",
                    "name": "Place Research Worker Pool",
                    "detail": f"Completed {counters_after_research['completedPlaces']}/{counters_after_research['totalPlaces']} places",
                    "status": "completed" if not counters_after_research["failedPlaces"] else "partial",
                }],
                **counters_after_research,
            },
        )

        # ── Mapbox Route Estimation & Scheduling ──
        await report_stage_progress(
            "map_route_estimates",
            "running",
            48,
            "Calculating distances, coordinates, and daily travel times…",
            orchestration={
                "phaseLabel": "Estimating routes and coordinates",
                "activeAgents": [{
                    "id": "route_agent",
                    "name": "Route & Schedule Agent",
                    "detail": f"Computing {profile.travel_mode} routes via Mapbox across {profile.days} day(s)",
                    "status": "running",
                }],
                **state.task_counters(),
            },
        )
        map_started = perf_counter()
        route_results = await asyncio.gather(*(
            planner_mod._route_day(
                client,
                [_format_candidate_to_attraction(c, planner_mod) for c in day_cands],
                [list(c.coordinates) if c.coordinates else None for c in day_cands],
                profile.travel_mode,
            )
            for day_cands in day_candidate_groups
        ))
        maps_complete = bool(planner_mod.MAP_TOKEN) and start_coords is not None and all(
            c.coordinates is not None for c in state.selected_places
        ) and all(
            route_ok or len(day_cands) < 2
            for day_cands, (_, route_ok) in zip(day_candidate_groups, route_results)
        )
        map_ms = round((perf_counter() - map_started) * 1000)
        state.agent_trace.append({
            "stage": "map_and_route_estimates",
            "status": "completed" if maps_complete else ("partial" if planner_mod.MAP_TOKEN else "unavailable"),
            "source": "mapbox",
            "durationMs": map_ms,
            "message": (
                "Resolved place coordinates and route travel estimates."
                if maps_complete
                else ("Some coordinates or routes are unavailable." if planner_mod.MAP_TOKEN else "Mapbox is not configured.")
            ),
        })
        await report_stage_progress(
            "map_route_estimates",
            "unavailable" if not planner_mod.MAP_TOKEN else ("completed" if maps_complete else "partial"),
            62,
            "Finished resolving available coordinates and route estimates.",
            map_ms,
            orchestration={
                "phaseLabel": "Routes & schedules computed",
                "activeAgents": [{
                    "id": "route_agent",
                    "name": "Route & Schedule Agent",
                    "detail": "Resolved place coordinates and route travel estimates",
                    "status": "completed" if maps_complete else "partial",
                }],
                **state.task_counters(),
            },
        )

        # Helper to materialize day_plans from state + candidates + research tasks
        def build_day_plans_from_state() -> list[dict[str, Any]]:
            built_days: list[dict[str, Any]] = []
            for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
                attractions = [_format_candidate_to_attraction(c, planner_mod) for c in day_cands]
                scheduled_stops, summary = planner_mod._schedule_stops(
                    attractions,
                    profile.daily_start_time,
                    profile.hours_per_day,
                    route_results[day_idx - 1][0],
                )
                day_food = []
                day_shopping = []
                day_photos = []
                for order_idx, (cand, stop) in enumerate(zip(day_cands, scheduled_stops), start=1):
                    task_id = f"research_d{day_idx}_s{order_idx}_{cand.place_id}"
                    task = state.research_tasks.get(task_id)
                    res = (task.result if task else {}) or {}

                    stop["placeId"] = cand.place_id
                    stop["researchTaskId"] = task_id
                    stop["researchStatus"] = task.status if task else "pending"
                    stop["address"] = res.get("address") or cand.address or profile.destination
                    stop["openingHours"] = res.get("openingHours") or cand.opening_hours or "Verify hours locally before visiting"
                    stop["facilities"] = res.get("facilities") or []
                    stop["nearbyAttractions"] = res.get("nearbyAttractions") or cand.nearby_attractions or []
                    stop["description"] = res.get("detailedDescription") or stop["description"]
                    stop["tips"] = res.get("tips") or stop["tips"]
                    stop["whyForYou"] = res.get("whyForYou") or f"Selected for your {profile.destination} itinerary."
                    stop["whatToCarry"] = res.get("whatToCarry") or []
                    stop["coordinates"] = list(cand.coordinates) if cand.coordinates else None
                    stop["coordinateSource"] = cand.coordinate_source
                    stop["locationName"] = stop["address"] or f"{stop['name']}, {profile.destination}"
                    stop["directionsUrl"] = build_directions_url(
                        stop["name"],
                        profile.destination,
                        profile.travel_mode,
                        stop["coordinates"],
                        stop["locationName"],
                    )
                    if res.get("estimatedCostRange"):
                        ecr = res["estimatedCostRange"]
                        stop["estimatedCostRange"] = {
                            "lowInr": ecr["lowInr"],
                            "highInr": max(ecr["lowInr"], ecr["highInr"]),
                            "label": "AI-generated estimate per person; not a verified price.",
                        }

                    def to_rec_payload(item_dict: dict[str, Any], rec_type: str) -> dict[str, Any]:
                        loc = item_dict.get("locationName") or f"{item_dict['name']}, {profile.destination}"
                        existing_img = item_dict.get("_imageData") or placeholder_image()
                        return {
                            "type": rec_type,
                            "name": item_dict["name"],
                            "description": item_dict.get("description", ""),
                            "locationName": loc,
                            "coordinates": None,
                            "coordinateSource": None,
                            "imageUrl": existing_img["imageUrl"],
                            "imageCredit": existing_img["imageCredit"],
                            "imageCreditUrl": existing_img["imageCreditUrl"],
                            "directionsUrl": build_directions_url(
                                item_dict["name"], profile.destination, profile.travel_mode, None, loc
                            ),
                        }

                    stop["foods"] = [to_rec_payload(item, "food") for item in res.get("foods", [])]
                    stop["photoSpots"] = [to_rec_payload(item, "photo_spot") for item in res.get("photoSpots", [])]
                    stop["shoppingItems"] = [to_rec_payload(item, "local_favorite") for item in res.get("shoppingItems", [])]
                    stop["localFavorites"] = list(stop["shoppingItems"])
                    stop["activities"] = [to_rec_payload(item, "activity") for item in res.get("activities", [])]
                    stop["extraCategories"] = [
                        {
                            "title": grp["title"],
                            "items": [to_rec_payload(item, "activity") for item in grp.get("items", [])],
                        }
                        for grp in res.get("extraCategories", [])
                        if grp.get("items")
                    ]
                    stop_img = res.get("_stopImageData") or placeholder_image()
                    stop["imageUrl"] = stop_img["imageUrl"]
                    stop["imageCredit"] = stop_img["imageCredit"]
                    stop["imageCreditUrl"] = stop_img["imageCreditUrl"]
                    stop["images"] = [stop_img["imageUrl"]]

                    for f in stop["foods"]:
                        day_food.append({"name": f["name"], "dish": "", "description": f["description"]})
                    for p in stop["photoSpots"]:
                        day_photos.append({"name": p["name"], "tip": p["description"], "bestTimeOfDay": cand.best_time_of_day})
                    for s in stop["shoppingItems"]:
                        day_shopping.append({"item": s["name"], "where": s["locationName"], "description": s["description"]})

                day_meals_payload = []
                for meal in meals_by_day[day_idx]:
                    loc = meal.locationName or f"{meal.name}, {profile.destination}"
                    meal_img = getattr(meal, "_imageData", None) or placeholder_image()
                    day_meals_payload.append({
                        "type": "meal",
                        "name": meal.name,
                        "description": meal.description,
                        "locationName": loc,
                        "coordinates": None,
                        "coordinateSource": None,
                        "imageUrl": meal_img["imageUrl"],
                        "imageCredit": meal_img["imageCredit"],
                        "imageCreditUrl": meal_img["imageCreditUrl"],
                        "directionsUrl": build_directions_url(meal.name, profile.destination, profile.travel_mode, None, loc),
                        "mealPeriod": meal.mealPeriod,
                        "estimatedCostRange": {
                            **meal.estimatedCostRange.model_dump(),
                            "label": "AI-generated estimate per person for this meal; not a verified price.",
                        },
                    })

                cost_items = [s["estimatedCostRange"] for s in scheduled_stops if not s["optional"] and s.get("estimatedCostRange")] + [
                    m["estimatedCostRange"] for m in day_meals_payload
                ]
                day_cost = {
                    "lowInr": sum(c["lowInr"] for c in cost_items),
                    "highInr": sum(c["highInr"] for c in cost_items),
                    "label": "AI-generated daily estimate per person; excludes transport and lodging.",
                }
                day_warnings = []
                if profile.daily_budget is not None and day_cost["highInr"] > profile.daily_budget:
                    day_warnings.append("The AI-estimated daily cost range may exceed the budget you entered.")

                built_days.append({
                    "dayNumber": day_idx,
                    "dateLabel": profile.day_dates[day_idx - 1] if day_idx - 1 < len(profile.day_dates) else "",
                    "theme": "Local highlights",
                    **summary,
                    "estimatedCostRange": day_cost,
                    "costEstimateBasis": day_cost["label"],
                    "meals": day_meals_payload,
                    "warnings": day_warnings,
                    "stops": scheduled_stops,
                    "foodRecommendations": day_food,
                    "shoppingRecommendations": day_shopping,
                    "photoSpots": day_photos,
                })
            return built_days

        # ── Agent 6: Dedicated Image Research Agent with Global Image Registry ──
        async def resolve_all_images(day_plans: list[dict[str, Any]], force_only_unresolved: bool = False) -> None:
            image_sem = asyncio.Semaphore(MEDIA_CONCURRENCY)
            reserved_urls: set[str] = set(state.image_registry.keys())
            lock = asyncio.Lock()
            lookup_jobs: list[tuple[dict[str, Any], str, str, str, str]] = []

            for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
                for order_idx, cand in enumerate(day_cands, start=1):
                    tid = f"research_d{day_idx}_s{order_idx}_{cand.place_id}"
                    task = state.research_tasks[tid]
                    res = task.result
                    if not force_only_unresolved or not res.get("_stopImageData") or res["_stopImageData"].get("imageUrl") == PLACEHOLDER_IMAGE_URL:
                        lookup_jobs.append((res, "_stopImageData", cand.name, cand.address, "attraction"))
                    for field, kind in (("foods", "food"), ("photoSpots", "photo_spot"), ("shoppingItems", "shopping"), ("activities", "activity")):
                        for item in res.get(field, []):
                            img = item.get("_imageData")
                            if not force_only_unresolved or not img or img.get("imageUrl") == PLACEHOLDER_IMAGE_URL:
                                lookup_jobs.append((item, "_imageData", item["name"], item.get("locationName") or cand.name, kind))
                    for grp in res.get("extraCategories", []):
                        for item in grp.get("items", []):
                            img = item.get("_imageData")
                            if not force_only_unresolved or not img or img.get("imageUrl") == PLACEHOLDER_IMAGE_URL:
                                lookup_jobs.append((item, "_imageData", item["name"], cand.name, "activity"))

            for meal in parsed_meals:
                img = getattr(meal, "_imageData", None)
                if not force_only_unresolved or not img or img.get("imageUrl") == PLACEHOLDER_IMAGE_URL:
                    lookup_jobs.append((meal, "_imageData", meal.name, meal.locationName or profile.destination, "meal"))

            targets = lookup_jobs[:MAX_IMAGE_LOOKUPS_PER_PLAN]

            async def resolve_job(target_obj, attr_key: str, q_name: str, loc: str, kind: str) -> None:
                data, used_ph = await planner_mod.resolve_image(
                    client,
                    q_name,
                    profile.destination,
                    image_sem,
                    reserved_urls,
                    lock,
                    location_name=loc,
                    item_kind=kind,
                    image_registry=state.image_registry,
                )
                if isinstance(target_obj, dict):
                    target_obj[attr_key] = data
                else:
                    setattr(target_obj, attr_key, data)

            tasks = [asyncio.create_task(resolve_job(*job)) for job in targets]
            if tasks:
                _, pending = await asyncio.wait(tasks, timeout=MEDIA_STAGE_TIMEOUT_SECONDS)
                for p in pending:
                    p.cancel()
                if pending:
                    await asyncio.gather(*pending, return_exceptions=True)

        await report_stage_progress(
            "image_enrichment",
            "running",
            66,
            "Fetching unique verified photos for all places and recommendations…",
            orchestration={
                "phaseLabel": "Finding unique recommendation images",
                "activeAgents": [{
                    "id": "image_agent",
                    "name": "Image Research Agent",
                    "detail": "Resolving unique photos across Wikimedia & online sources",
                    "status": "running",
                }],
                **state.task_counters(),
            },
        )
        img_started = perf_counter()
        day_plans = build_day_plans_from_state()
        await resolve_all_images(day_plans)
        day_plans = build_day_plans_from_state()
        img_ms = round((perf_counter() - img_started) * 1000)

        # ── Agent 5 & 7: Global Duplicate & Completeness Detection + Backward/Forward Loop ──
        async def fix_missing_or_failed_tasks() -> bool:
            incomplete_ids = [
                tid
                for tid, task in state.research_tasks.items()
                if (
                    task.status == "failed"
                    or not task.result.get("foods")
                    or not task.result.get("photoSpots")
                    or not task.result.get("shoppingItems")
                )
                and task.retry_count <= state.max_worker_retries
            ]
            if not incomplete_ids:
                return False
            for tid in incomplete_ids:
                state.research_tasks[tid].retry_count = 0
            await run_worker_pool(incomplete_ids)
            return True

        while state.backtrack_count <= state.max_backtracks:
            dupe_issues = detect_global_duplicates(state, day_plans)
            has_incomplete = any(
                (t.status == "failed" or not t.result.get("foods") or not t.result.get("photoSpots") or not t.result.get("shoppingItems"))
                and t.retry_count <= state.max_worker_retries
                for t in state.research_tasks.values()
            )
            if not dupe_issues and not has_incomplete:
                break
            if state.backtrack_count >= state.max_backtracks:
                state.duplicate_issues = dupe_issues
                break

            state.backtrack_count += 1
            await report_stage_progress(
                "image_enrichment",
                "running",
                78,
                f"Detected {len(dupe_issues)} duplicate or incomplete task(s); running self-correction cycle {state.backtrack_count}…",
                orchestration={
                    "phaseLabel": f"Checking duplicates & correcting (cycle {state.backtrack_count})",
                    "activeAgents": [{
                        "id": "dedupe_agent",
                        "name": "Deduplication & Self-Correction Agent",
                        "detail": f"Resolving {len(dupe_issues)} duplicate/incomplete item(s) (cycle {state.backtrack_count})",
                        "status": "running",
                    }],
                    **state.task_counters(),
                },
            )

            global_used_names = [s["name"] for d in day_plans for s in d["stops"]] + [
                item["name"]
                for d in day_plans
                for s in d["stops"]
                for item in (s["foods"] + s["photoSpots"] + s["shoppingItems"] + s["activities"])
            ]
            selected_keys = {normalize_entity_key(c.name) for d_cands in day_candidate_groups for c in d_cands}
            used_candidate_pool = {normalize_entity_key(c.name) for d_cands in day_candidate_groups for c in d_cands}
            unused_candidates = [c for c in state.candidates if normalize_entity_key(c.name) not in used_candidate_pool]

            affected_task_ids: set[str] = set()
            meal_fix_needed = False
            image_retry_needed = False
            replaced_place_tasks: list[str] = []

            for issue in dupe_issues:
                if issue.kind == "place":
                    # Backward route to Destination Discovery / Selection for a replacement stop
                    parts = issue.duplicate_ref.split(":")
                    try:
                        d_num = int(parts[1])
                        s_order = int(parts[3])
                    except (IndexError, ValueError):
                        d_num, s_order = 0, 0
                    if 1 <= d_num <= len(day_candidate_groups) and 1 <= s_order <= len(day_candidate_groups[d_num - 1]):
                        if not unused_candidates:
                            fresh = await discover_candidates(exclude_list=list(selected_keys), count_override=3)
                            for fc in fresh:
                                if normalize_entity_key(fc.name) not in selected_keys:
                                    state.candidates.append(fc)
                                    unused_candidates.append(fc)
                        if unused_candidates:
                            replacement = unused_candidates.pop(0)
                            selected_keys.add(normalize_entity_key(replacement.name))
                            day_candidate_groups[d_num - 1][s_order - 1] = replacement
                            old_tid = issue.affected_task_id
                            state.research_tasks.pop(old_tid, None)
                            new_tid = f"research_d{d_num}_s{s_order}_{replacement.place_id}"
                            state.research_tasks[new_tid] = ResearchTaskState(
                                task_id=new_tid,
                                place_id=replacement.place_id,
                                place_name=replacement.name,
                                day_number=d_num,
                                order=s_order,
                                coordinates=replacement.coordinates,
                                nearby_context=replacement.address or profile.destination,
                                visit_time=replacement.best_time_of_day,
                                available_duration_mins=replacement.estimated_duration_mins,
                                interests=profile.interests,
                            )
                            replaced_place_tasks.append(new_tid)
                            state.duplicate_corrections += 1
                elif issue.kind == "meal":
                    meal_fix_needed = True
                elif issue.kind in {"food", "shopping", "photo_spot", "activity"} and issue.affected_task_id in state.research_tasks:
                    affected_task_ids.add(issue.affected_task_id)
                elif issue.kind == "image":
                    image_retry_needed = True

            if replaced_place_tasks:
                await run_worker_pool(replaced_place_tasks, exclude_names=global_used_names)

            if meal_fix_needed:
                state.duplicate_corrections += 1
                try:
                    fresh_meals_raw = await planner_mod._call_agent(
                        client,
                        "meals",
                        "Provide completely distinct meal ideas for each dayNumber and mealPeriod. Never repeat restaurant or dish names.",
                        request_json,
                        profile.days * len(meal_periods),
                        MealIdea,
                    )
                    fresh_meals = planner_mod._parse_agent_items("meals", fresh_meals_raw, profile.days * len(meal_periods), MealIdea)
                    for d_key in meals_by_day:
                        meals_by_day[d_key] = [m for m in fresh_meals if m.dayNumber == d_key]
                        meals_by_day[d_key].sort(key=lambda m: meal_periods.index(m.mealPeriod))
                    parsed_meals = fresh_meals
                except Exception:
                    pass

            for tid, task in state.research_tasks.items():
                if not task.result.get("foods") or not task.result.get("photoSpots") or not task.result.get("shoppingItems") or task.status == "failed":
                    affected_task_ids.add(tid)

            if affected_task_ids:
                state.duplicate_corrections += len(affected_task_ids)
                for tid in affected_task_ids:
                    state.research_tasks[tid].retry_count = 0
                await run_worker_pool(list(affected_task_ids), exclude_names=global_used_names)

            if replaced_place_tasks or affected_task_ids or meal_fix_needed or image_retry_needed:
                day_plans = build_day_plans_from_state()
                await resolve_all_images(day_plans, force_only_unresolved=True)
                day_plans = build_day_plans_from_state()
            else:
                await fix_missing_or_failed_tasks()
                break

        final_dupes = detect_global_duplicates(state, day_plans)
        state.duplicate_issues = final_dupes
        itinerary_check = validate_final_itinerary(state, day_plans, final_dupes)

        all_img_urls = [
            s.get("imageUrl") for d in day_plans for s in d["stops"]
        ] + [
            item.get("imageUrl")
            for d in day_plans
            for s in d["stops"]
            for item in (s["foods"] + s["photoSpots"] + s["shoppingItems"] + s["activities"])
        ] + [
            m.get("imageUrl") for d in day_plans for m in d["meals"]
        ]
        fallback_imgs = sum(1 for u in all_img_urls if not u or u == PLACEHOLDER_IMAGE_URL)

        state.agent_trace.append({
            "stage": "image_enrichment",
            "status": "partial" if fallback_imgs else "completed",
            "source": "photo_providers",
            "durationMs": img_ms,
            "message": (
                f"Resolved {len(all_img_urls) - fallback_imgs} of {len(all_img_urls)} unique online photos across places and cards."
                if fallback_imgs
                else f"Resolved unique online photos for all {len(all_img_urls)} itinerary cards."
            ),
        })
        await report_stage_progress(
            "image_enrichment",
            "partial" if fallback_imgs else "completed",
            84,
            state.agent_trace[-1]["message"],
            img_ms,
            orchestration={
                "phaseLabel": "Validated images and deduplicated cards",
                "activeAgents": [
                    {
                        "id": "image_agent",
                        "name": "Image Research Agent",
                        "detail": f"Resolved {len(all_img_urls) - fallback_imgs}/{len(all_img_urls)} photos",
                        "status": "partial" if fallback_imgs else "completed",
                    },
                    {
                        "id": "validation_agent",
                        "name": "Validation & Cost Agent",
                        "detail": "Checking daily schedule, timing & cost estimates",
                        "status": "running",
                    },
                ],
                **state.task_counters(),
            },
        )

        # ── Agent 8: Final Validation & Summary ──
        total_ms = round((perf_counter() - run_started) * 1000)
        state.snapshot_checkpoint("final_validation", total_ms, f"Validation status: {itinerary_check['status']}")
        state.agent_trace.append({
            "stage": "schedule_and_itinerary_checks",
            "status": "completed" if itinerary_check["status"] == "passed" else "partial",
            "source": "orchestrator",
            "durationMs": total_ms,
            "message": f"Validated {len(day_plans)} days, {itinerary_check['scheduledStopCount']} stops, {state.duplicate_corrections} duplicate fix(es).",
        })
        state.agent_trace.append({
            "stage": "daily_cost_estimates",
            "status": "completed",
            "source": "core",
            "durationMs": 0,
            "message": "Summed per-person entry and meal estimates; transport and lodging are excluded.",
        })
        state.agent_trace.append({
            "stage": "weather_and_opening_days",
            "status": "unavailable",
            "source": "core",
            "durationMs": 0,
            "message": "No weather or verified live opening-hours provider is configured; confirm hours locally.",
        })
        await report_stage_progress(
            "schedule_and_estimate_costs",
            "partial" if itinerary_check["status"] == "warnings" else "completed",
            94,
            "Finished validating multi-agent research, schedule, and duplicates.",
            total_ms,
            orchestration={
                "phaseLabel": "Final quality validation complete",
                "activeAgents": [{
                    "id": "validation_agent",
                    "name": "Validation & Cost Agent",
                    "detail": f"Validated {len(day_plans)} days & {itinerary_check['scheduledStopCount']} stops",
                    "status": "completed" if itinerary_check["status"] == "passed" else "partial",
                }],
                **state.task_counters(),
            },
        )

    warnings = [
        "Recommendations and visit durations are AI-generated estimates. Verify venue details, opening hours, prices, and local guidance before visiting.",
        "Daily cost ranges are AI-generated estimates per person for attraction entry and suggested meals; transport and lodging are excluded.",
        "Weather forecasts and verified opening-day checks are unavailable because no provider is configured.",
    ] + itinerary_check["warnings"]

    scheduled_stops = [
        stop for day in day_plans for stop in day["stops"] if not stop["optional"]
    ]
    avg_visit = round(sum(s["durationMins"] for s in scheduled_stops) / len(scheduled_stops)) if scheduled_stops else 0
    busiest_workload = max((d["workloadPercent"] for d in day_plans), default=0)

    return {
        "destination": profile.destination,
        "startCoordinates": start_coords,
        "days": profile.days,
        "dailyStartTime": profile.daily_start_time,
        "dailyHours": profile.hours_per_day,
        "pace": profile.pace if profile.pace != "auto" else planner_mod._classify_pace(busiest_workload),
        "paceSelection": profile.pace,
        "travelMode": profile.travel_mode,
        "interests": profile.interests,
        "countMode": profile.count_mode,
        "placesPerDay": profile.places_per_day,
        "totalPlaces": profile.total_places,
        "startDate": profile.start_date.isoformat() if profile.start_date else None,
        "dailyBudget": profile.daily_budget,
        "foodPreference": profile.food_preference,
        "startingArea": profile.starting_area,
        "sourceProvider": "groq",
        "generatedContentNotice": "AI-generated suggestions built by Wanderlust Multi-Agent Planner; confirm hours and availability before travel.",
        "weatherStatus": "unavailable",
        "itineraryCheck": itinerary_check,
        "agentTrace": state.agent_trace,
        "orchestrationMeta": {
            "tripId": state.trip_id,
            "candidateCount": len(state.candidates),
            "researchTasks": state.task_counters(),
            "duplicateCorrections": state.duplicate_corrections,
            "backtrackCount": state.backtrack_count,
            "checkpoints": [cp.model_dump() for cp in state.checkpoints],
            "imageRegistrySize": len(state.image_registry),
        },
        "warnings": warnings,
        "totalDistanceKm": round(sum(d["estimatedDistanceKm"] for d in day_plans), 1),
        "totalTravelMins": sum(d["estimatedTravelMins"] for d in day_plans),
        "averageVisitMins": avg_visit,
        "dayPlans": day_plans,
    }
