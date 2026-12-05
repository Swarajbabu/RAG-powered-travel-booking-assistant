import asyncio
from typing import Any

import httpx

from ..media import PLACEHOLDER_IMAGE_URL
from ..state import CandidatePlace, OrchestratorState, TravelProfile
from .schemas import MealIdea


MEDIA_CONCURRENCY = 10
MEDIA_STAGE_TIMEOUT_SECONDS = 22.0
MAX_IMAGE_LOOKUPS_PER_PLAN = 160


async def resolve_all_images(
    client: httpx.AsyncClient,
    planner_mod,
    state: OrchestratorState,
    profile: TravelProfile,
    day_candidate_groups: list[list[CandidatePlace]],
    parsed_meals: list[MealIdea],
    force_only_unresolved: bool = False,
) -> None:
    """Image Research Agent: resolve unique verified photos across all stops, recommendations, and meals."""
    image_sem = asyncio.Semaphore(MEDIA_CONCURRENCY)
    reserved_urls: set[str] = set(state.image_registry.keys())
    lock = asyncio.Lock()
    lookup_jobs: list[tuple[Any, str, str, str, str]] = []

    for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
        for order_idx, cand in enumerate(day_cands, start=1):
            tid = f"research_d{day_idx}_s{order_idx}_{cand.place_id}"
            task = state.research_tasks[tid]
            res = task.result
            if not force_only_unresolved or not res.get("_stopImageData") or res["_stopImageData"].get("imageUrl") == PLACEHOLDER_IMAGE_URL:
                lookup_jobs.append((res, "_stopImageData", cand.name, cand.address, "attraction"))
            for field, kind in (
                ("foods", "food"),
                ("photoSpots", "photo_spot"),
                ("shoppingItems", "shopping"),
                ("activities", "activity"),
            ):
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

    async def resolve_job(target_obj: Any, attr_key: str, q_name: str, loc: str, kind: str) -> None:
        data, _used_ph = await planner_mod.resolve_image(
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


def summarize_image_coverage(day_plans: list[dict[str, Any]]) -> tuple[int, int]:
    """Return (total_image_count, fallback_placeholder_count) across all itinerary cards."""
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
    return len(all_img_urls), fallback_imgs
