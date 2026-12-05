import asyncio
from typing import Any, Awaitable, Callable

import httpx

from ..dedupe_and_validate import detect_global_duplicates, validate_final_itinerary
from ..state import CandidatePlace, OrchestratorState, ResearchTaskState, TravelProfile, normalize_entity_key
from .discovery_agent import discover_candidates
from .image_agent import resolve_all_images
from .meals_agent import generate_raw_meals, organize_meals_by_day
from .place_research_agent import get_incomplete_task_ids, run_worker_pool
from .route_schedule_agent import build_day_plans, compute_day_routes
from .schemas import MealIdea


async def run_dedupe_and_self_correction_loop(
    client: httpx.AsyncClient,
    planner_mod,
    state: OrchestratorState,
    profile: TravelProfile,
    request_json: str,
    groq_sem: asyncio.Semaphore,
    day_candidate_groups: list[list[CandidatePlace]],
    route_results: list[tuple[list[dict[str, Any]], bool]],
    meals_by_day: dict[int, list[MealIdea]],
    parsed_meals: list[MealIdea],
    day_plans: list[dict[str, Any]],
    report_progress: Callable[..., Awaitable[None]],
) -> tuple[
    list[dict[str, Any]],
    list[tuple[list[dict[str, Any]], bool]],
    list[MealIdea],
]:
    """Deduplication & Self-Correction Agent: detect duplicates/incomplete tasks and route backward fixes."""
    while state.backtrack_count <= state.max_backtracks:
        dupe_issues = detect_global_duplicates(state, day_plans)
        has_incomplete = bool(get_incomplete_task_ids(state))
        if not dupe_issues and not has_incomplete:
            break
        if state.backtrack_count >= state.max_backtracks:
            state.duplicate_issues = dupe_issues
            break

        state.backtrack_count += 1
        await report_progress(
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
        selected_keys = {
            normalize_entity_key(c.name)
            for d_cands in day_candidate_groups
            for c in d_cands
        }
        unused_candidates = [
            c for c in state.candidates if normalize_entity_key(c.name) not in selected_keys
        ]

        affected_task_ids: set[str] = set()
        meal_fix_needed = False
        image_retry_needed = False
        replaced_place_tasks: list[str] = []
        correction_progress_start = 78 + ((state.backtrack_count - 1) * 5)

        for issue in dupe_issues:
            if issue.kind == "place":
                parts = issue.duplicate_ref.split(":")
                try:
                    d_num = int(parts[1])
                    s_order = int(parts[3])
                except (IndexError, ValueError):
                    d_num, s_order = 0, 0
                if 1 <= d_num <= len(day_candidate_groups) and 1 <= s_order <= len(day_candidate_groups[d_num - 1]):
                    if not unused_candidates:
                        fresh = await discover_candidates(
                            client,
                            planner_mod,
                            profile,
                            request_json,
                            target_count=3,
                            exclude_list=list(selected_keys),
                        )
                        for fc in fresh:
                            if normalize_entity_key(fc.name) not in selected_keys:
                                state.candidates.append(fc)
                                unused_candidates.append(fc)
                                provider = fc.source_provider.split("+")[-1]
                                if provider in {"groq", "gemini"}:
                                    state.source_providers.add(provider)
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
            state.selected_places = [c for day_cands in day_candidate_groups for c in day_cands]
            route_results = await compute_day_routes(
                client, planner_mod, day_candidate_groups, profile.travel_mode
            )
            await run_worker_pool(
                client,
                planner_mod,
                state,
                profile,
                groq_sem,
                replaced_place_tasks,
                report_progress,
                exclude_names=global_used_names,
                progress_start=correction_progress_start + 1,
                progress_end=correction_progress_start + 4,
            )

        if meal_fix_needed:
            try:
                fresh_meals_raw = await generate_raw_meals(
                    client, planner_mod, request_json, profile.days, retry_distinct=True
                )
                state.source_providers.add(getattr(fresh_meals_raw, "provider", "groq"))
                fresh_meals, candidate_meals_by_day = organize_meals_by_day(
                    planner_mod, fresh_meals_raw, profile.days, strict=False
                )
                for d_key, d_meals in candidate_meals_by_day.items():
                    meals_by_day[d_key] = d_meals
                parsed_meals = fresh_meals
                state.duplicate_corrections += 1
            except Exception as exc:
                state.warnings.append(f"Meal deduplication retry skipped ({type(exc).__name__}).")

        retryable_incomplete_ids = set(affected_task_ids)
        retryable_incomplete_ids.update(get_incomplete_task_ids(state))

        if retryable_incomplete_ids:
            state.duplicate_corrections += len(retryable_incomplete_ids)
            for tid in retryable_incomplete_ids:
                if state.research_tasks[tid].status == "failed":
                    state.research_tasks[tid].retry_count = state.max_worker_retries
                else:
                    state.research_tasks[tid].retry_count = 0
            await run_worker_pool(
                client,
                planner_mod,
                state,
                profile,
                groq_sem,
                list(retryable_incomplete_ids),
                report_progress,
                exclude_names=global_used_names,
                progress_start=correction_progress_start + (5 if replaced_place_tasks else 1),
                progress_end=correction_progress_start + (8 if replaced_place_tasks else 4),
            )

        if replaced_place_tasks or retryable_incomplete_ids or meal_fix_needed or image_retry_needed:
            day_plans = build_day_plans(
                planner_mod, state, profile, day_candidate_groups, route_results, meals_by_day
            )
            await resolve_all_images(
                client,
                planner_mod,
                state,
                profile,
                day_candidate_groups,
                parsed_meals,
                force_only_unresolved=True,
            )
            day_plans = build_day_plans(
                planner_mod, state, profile, day_candidate_groups, route_results, meals_by_day
            )
        else:
            incomplete_ids = get_incomplete_task_ids(state)
            if incomplete_ids:
                for tid in incomplete_ids:
                    state.research_tasks[tid].retry_count = 0
                await run_worker_pool(
                    client,
                    planner_mod,
                    state,
                    profile,
                    groq_sem,
                    incomplete_ids,
                    report_progress,
                    progress_start=correction_progress_start + 1,
                    progress_end=correction_progress_start + 4,
                )
            break

    return day_plans, route_results, parsed_meals


def run_final_validation(
    state: OrchestratorState,
    day_plans: list[dict[str, Any]],
) -> dict[str, Any]:
    """Validation Agent: run final duplicate & itinerary quality checks."""
    final_dupes = detect_global_duplicates(state, day_plans)
    state.duplicate_issues = final_dupes
    return validate_final_itinerary(state, day_plans, final_dupes)
