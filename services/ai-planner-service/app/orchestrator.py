import asyncio
import json
from time import perf_counter
from typing import Any, Awaitable, Callable

import httpx

from .agents import (
    CostRange,
    DiscoveryCandidate,
    ExtraCategoryGroup,
    GROQ_CALL_CONCURRENCY,
    MEAL_PERIODS,
    MealIdea,
    PlaceResearchPayload,
    RecommendationIdea,
    WORKER_POOL_CONCURRENCY,
    build_day_plans,
    build_travel_profile,
    compute_day_routes,
    create_research_tasks,
    discover_candidates,
    ensure_minimum_candidates,
    generate_raw_meals,
    get_incomplete_task_ids,
    organize_meals_by_day,
    resolve_all_images,
    run_dedupe_and_self_correction_loop,
    run_final_validation,
    run_worker_pool,
    select_and_cluster_places,
    summarize_image_coverage,
)
from .state import OrchestratorState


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
    state.snapshot_checkpoint(
        "requirement_processing", 0, f"Target {total_stops_needed} stops over {profile.days} days."
    )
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
        # ── Agent 2: Destination Discovery Agent + Meals Recommendation Agent ──
        discovery_started = perf_counter()
        candidate_count = max(10, min(40, total_stops_needed + max(4, total_stops_needed // 3)))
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
                        "detail": f"Planning {profile.days * len(MEAL_PERIODS)} daily meals",
                        "status": "running",
                    },
                ],
                **state.task_counters(),
            },
        )

        discovered_candidates, raw_meals = await asyncio.gather(
            discover_candidates(client, planner_mod, profile, request_json, candidate_count),
            generate_raw_meals(client, planner_mod, request_json, profile.days),
        )
        discovery_ms = round((perf_counter() - discovery_started) * 1000)

        discovered_candidates = await ensure_minimum_candidates(
            client,
            planner_mod,
            profile,
            request_json,
            discovered_candidates,
            total_stops_needed,
        )
        for candidate in discovered_candidates:
            provider = candidate.source_provider.split("+")[-1]
            if provider in {"groq", "gemini"}:
                state.source_providers.add(provider)
        state.source_providers.add(getattr(raw_meals, "provider", "groq"))
        state.candidates = discovered_candidates
        state.agent_trace.append({
            "stage": "destination_discovery",
            "status": "completed",
            "source": "orchestrator",
            "durationMs": discovery_ms,
            "message": f"Discovered and deduplicated {len(state.candidates)} candidate places in {profile.destination}.",
        })

        parsed_meals, meals_by_day = organize_meals_by_day(
            planner_mod, raw_meals, profile.days, strict=True
        )

        # ── Agent 3: Selection & Spatial Clustering Agent ──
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
        state.selected_places, day_candidate_groups = select_and_cluster_places(
            state.candidates, profile, start_coords, total_stops_needed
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

        # ── Agent 4: Place Research Worker Pool Agent ──
        create_research_tasks(state, day_candidate_groups, profile)
        groq_sem = asyncio.Semaphore(GROQ_CALL_CONCURRENCY)
        await run_worker_pool(
            client,
            planner_mod,
            state,
            profile,
            groq_sem,
            list(state.research_tasks.keys()),
            report_stage_progress,
        )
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

        # A plan with missing required place research is not a successful result.
        # Do not let downstream scheduling turn failed worker objectives into a
        # superficially complete itinerary.
        if counters_after_research["failedPlaces"] or counters_after_research["completedPlaces"] != counters_after_research["totalPlaces"]:
            failed_tasks = [
                task for task in state.research_tasks.values()
                if task.status != "completed"
            ]
            failed_names = [
                task.place_name for task in failed_tasks
            ]
            last_error = failed_tasks[0].error_reason.casefold() if failed_tasks else ""
            if "429" in last_error or "rate limit" in last_error:
                failure_cause = "Groq rate limit"
            elif "connect" in last_error:
                failure_cause = "connection to Groq"
            elif "timed out" in last_error or "timeout" in last_error:
                failure_cause = "Groq request timeout"
            elif "output limit" in last_error:
                failure_cause = "response exceeded the output limit"
            else:
                failure_cause = "invalid or incomplete agent response"
            raise planner_mod.PlannerOutputError(
                "Place research did not complete for every selected stop: "
                + ", ".join(failed_names[:5])
                + f". Last failure category: {failure_cause}."
            )

        # The last per-worker callback is an activity update. Emit a terminal
        # stage update so clients never retain a running label after the pool
        # has completed.
        await report_stage_progress(
            "place_meal_recommendations",
            "completed",
            45,
            f"All {counters_after_research['totalPlaces']} selected places were researched.",
            research_ms,
            orchestration={
                "phaseLabel": "Place and meal research complete",
                **counters_after_research,
                "activeAgents": [{
                    "id": "research_pool",
                    "name": "Place Research Worker Pool",
                    "detail": f"Completed {counters_after_research['completedPlaces']}/{counters_after_research['totalPlaces']} places",
                    "status": "completed",
                }],
            },
        )

        # ── Agent 5: Route & Schedule Agent ──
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
        route_results = await compute_day_routes(
            client, planner_mod, day_candidate_groups, profile.travel_mode
        )
        maps_complete = (
            bool(planner_mod.MAP_TOKEN)
            and start_coords is not None
            and all(c.coordinates is not None for c in state.selected_places)
            and all(
                route_ok or len(day_cands) < 2
                for day_cands, (_, route_ok) in zip(day_candidate_groups, route_results)
            )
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

        # ── Agent 6: Image Research Agent ──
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
        day_plans = build_day_plans(
            planner_mod, state, profile, day_candidate_groups, route_results, meals_by_day
        )
        await resolve_all_images(
            client, planner_mod, state, profile, day_candidate_groups, parsed_meals
        )
        day_plans = build_day_plans(
            planner_mod, state, profile, day_candidate_groups, route_results, meals_by_day
        )
        img_ms = round((perf_counter() - img_started) * 1000)

        # ── Agent 7: Deduplication & Self-Correction + Final Validation Agent ──
        day_plans, route_results, parsed_meals = await run_dedupe_and_self_correction_loop(
            client,
            planner_mod,
            state,
            profile,
            request_json,
            groq_sem,
            day_candidate_groups,
            route_results,
            meals_by_day,
            parsed_meals,
            day_plans,
            report_stage_progress,
        )
        incomplete_task_ids = get_incomplete_task_ids(state)
        unfinished_tasks = [
            task for task in state.research_tasks.values()
            if task.status != "completed"
        ]
        if incomplete_task_ids or unfinished_tasks:
            incomplete_names = sorted({
                state.research_tasks[task_id].place_name
                for task_id in incomplete_task_ids
                if task_id in state.research_tasks
            } | {task.place_name for task in unfinished_tasks})
            raise planner_mod.PlannerOutputError(
                "Place research did not complete for every selected stop: "
                + ", ".join(incomplete_names)
            )
        final_research_counters = state.task_counters()
        if (
            final_research_counters["completedPlaces"] != final_research_counters["totalPlaces"]
            or final_research_counters["failedPlaces"]
            or final_research_counters["pendingPlaces"]
            or final_research_counters["runningPlaces"]
        ):
            raise planner_mod.PlannerOutputError(
                "Place research did not finish with a complete, validated result."
            )
        await report_stage_progress(
            "place_meal_recommendations",
            "completed",
            92,
            f"All {final_research_counters['totalPlaces']} selected places were researched and validated.",
            orchestration={
                "phaseLabel": "Place research and corrections validated",
                "activeAgents": [{
                    "id": "research_pool",
                    "name": "Place Research Worker Pool",
                    "detail": f"Completed {final_research_counters['completedPlaces']}/{final_research_counters['totalPlaces']} places",
                    "status": "completed",
                }],
                **final_research_counters,
            },
        )
        itinerary_check = run_final_validation(state, day_plans)

        total_imgs, fallback_imgs = summarize_image_coverage(day_plans)
        state.agent_trace.append({
            "stage": "image_enrichment",
            "status": "partial" if fallback_imgs else "completed",
            "source": "photo_providers",
            "durationMs": img_ms,
            "message": (
                f"Resolved {total_imgs - fallback_imgs} of {total_imgs} unique online photos across places and cards."
                if fallback_imgs
                else f"Resolved unique online photos for all {total_imgs} itinerary cards."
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
                        "detail": f"Resolved {total_imgs - fallback_imgs}/{total_imgs} photos",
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

        # ── Final Validation & Summary ──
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
        "sourceProvider": (
            next(iter(state.source_providers))
            if len(state.source_providers) == 1
            else "groq+gemini" if state.source_providers else "groq"
        ),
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
