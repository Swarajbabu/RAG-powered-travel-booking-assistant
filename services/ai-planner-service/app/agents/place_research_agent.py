"""Place Research Worker Pool Agent.

Purpose:
    Independently research each selected attraction in parallel (overview, foods,
    photo spots, shopping items, activities, facilities, and cost estimates).
Inputs:
    `OrchestratorState` with `research_tasks`, `TravelProfile`, and task IDs.
Outputs:
    Updates each `ResearchTaskState.result` and `status` in-place.
Interactions:
    Invoked by `orchestrator.py` for the main research pass and by
    `dedupe_validation_agent.py` for targeted retries of duplicate/incomplete tasks.
"""

import asyncio
import json
from typing import Any, Awaitable, Callable

import httpx

from ..prompts import PLACE_RESEARCH_SYSTEM_PROMPT
from ..state import CandidatePlace, OrchestratorState, ResearchTaskState, TravelProfile
from .schemas import PlaceResearchPayload


WORKER_POOL_CONCURRENCY = 3
GROQ_CALL_CONCURRENCY = 2


def create_research_tasks(
    state: OrchestratorState,
    day_candidate_groups: list[list[CandidatePlace]],
    profile: TravelProfile,
) -> None:
    """Create independent Place Research tasks (1 per selected stop) on OrchestratorState."""
    for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
        for order_idx, cand in enumerate(day_cands, start=1):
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


def build_worker_agents(counters: dict[str, Any], phase_prefix: str = "Researching") -> list[dict[str, str]]:
    """Format active worker statuses for orchestration progress updates."""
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


async def research_single_place(
    client: httpx.AsyncClient,
    planner_mod,
    state: OrchestratorState,
    profile: TravelProfile,
    groq_sem: asyncio.Semaphore,
    task: ResearchTaskState,
    worker_id: str,
    exclude_names: list[str] | None = None,
) -> None:
    """Research a single place independently with bounded retries and error isolation."""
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

    while task.retry_count <= state.max_worker_retries:
        try:
            async with groq_sem:
                raw = await planner_mod._call_agent(
                    client,
                    "place_research",
                    PLACE_RESEARCH_SYSTEM_PROMPT,
                    task_context,
                    1,
                    PlaceResearchPayload,
                )
            if not raw:
                raise ValueError("Empty place research response")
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


async def run_worker_pool(
    client: httpx.AsyncClient,
    planner_mod,
    state: OrchestratorState,
    profile: TravelProfile,
    groq_sem: asyncio.Semaphore,
    task_ids: list[str],
    report_progress: Callable[..., Awaitable[None]],
    exclude_names: list[str] | None = None,
) -> None:
    """Place Research Worker Pool Agent: execute research tasks concurrently across bounded workers."""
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
            await report_progress(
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
            await research_single_place(
                client,
                planner_mod,
                state,
                profile,
                groq_sem,
                task,
                worker_id,
                exclude_names=exclude_names,
            )
            done_counters = state.task_counters()
            done_agents = build_worker_agents(done_counters) or [{
                "id": worker_id,
                "name": f"Place Research {worker_id.replace('-', ' ').title()}",
                "detail": f"Finished {task.place_name} ({done_counters['completedPlaces']}/{done_counters['totalPlaces']})",
                "status": "completed" if task.status == "completed" else task.status,
            }]
            await report_progress(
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


def get_incomplete_task_ids(state: OrchestratorState) -> list[str]:
    """Return IDs of failed or incomplete place research tasks that still have retries left."""
    return [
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
