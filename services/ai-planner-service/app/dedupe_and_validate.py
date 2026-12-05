from typing import Any

from .media import PLACEHOLDER_IMAGE_URL
from .state import (
    DuplicateIssue,
    OrchestratorState,
    haversine_km,
    normalize_entity_key,
    normalize_image_key,
)


def detect_global_duplicates(state: OrchestratorState, day_plans: list[dict[str, Any]]) -> list[DuplicateIssue]:
    """Detect duplicate places, meals, nested recommendations, and image URLs across the whole itinerary."""
    issues: list[DuplicateIssue] = []

    seen_places: list[tuple[str, str, tuple[float, float] | None, str]] = []
    seen_meals: dict[str, str] = {}
    seen_items_by_kind: dict[str, dict[str, str]] = {
        "food": {},
        "shopping": {},
        "photo_spot": {},
        "activity": {},
    }
    seen_images: dict[str, str] = {}

    def check_image(url: str, ref_label: str, task_id: str, item_name: str) -> None:
        if not url or PLACEHOLDER_IMAGE_URL in url or url.startswith("/images/itinerary/"):
            return
        key = normalize_image_key(url)
        if not key:
            return
        if key in seen_images:
            issues.append(DuplicateIssue(
                kind="image",
                normalized_key=key,
                description=f"Image URL '{key}' repeated between '{seen_images[key]}' and '{ref_label}'.",
                primary_ref=seen_images[key],
                duplicate_ref=ref_label,
                affected_task_id=task_id,
                affected_item_name=item_name,
            ))
        else:
            seen_images[key] = ref_label

    for day in day_plans:
        day_num = day.get("dayNumber", 0)
        for meal in day.get("meals", []):
            m_name = str(meal.get("name", ""))
            m_key = normalize_entity_key(m_name)
            ref = f"day:{day_num}:meal:{meal.get('mealPeriod', '')}"
            if m_key and m_key in seen_meals:
                issues.append(DuplicateIssue(
                    kind="meal",
                    normalized_key=m_key,
                    description=f"Meal '{m_name}' duplicated across days ({seen_meals[m_key]} and {ref}).",
                    primary_ref=seen_meals[m_key],
                    duplicate_ref=ref,
                    affected_item_name=m_name,
                ))
            elif m_key:
                seen_meals[m_key] = ref
            check_image(meal.get("imageUrl", ""), ref, f"meal:{day_num}:{meal.get('mealPeriod', '')}", m_name)

        for stop in day.get("stops", []):
            task_id = str(stop.get("researchTaskId") or f"day{day_num}_stop{stop.get('order')}")
            s_name = str(stop.get("name", ""))
            s_key = normalize_entity_key(s_name)
            s_id = str(stop.get("placeId") or s_key)
            s_coord = stop.get("coordinates")
            ref = f"day:{day_num}:stop:{stop.get('order')}"

            matched_primary = None
            for prev_id, prev_key, prev_coord, prev_ref in seen_places:
                if (s_id and prev_id == s_id) or (s_key and prev_key == s_key):
                    matched_primary = prev_ref
                    break
                if s_coord and prev_coord:
                    dist = haversine_km(s_coord, prev_coord)
                    if dist is not None and dist < 0.08 and s_key and prev_key and (
                        set(s_key.split()) & set(prev_key.split())
                    ):
                        matched_primary = prev_ref
                        break

            if matched_primary:
                issues.append(DuplicateIssue(
                    kind="place",
                    normalized_key=s_key,
                    description=f"Stop '{s_name}' duplicated ({matched_primary} and {ref}).",
                    primary_ref=matched_primary,
                    duplicate_ref=ref,
                    affected_task_id=task_id,
                    affected_item_name=s_name,
                ))
            else:
                seen_places.append((s_id, s_key, tuple(s_coord) if s_coord else None, ref))

            check_image(stop.get("imageUrl", ""), ref, task_id, s_name)

            category_lists = [
                ("food", stop.get("foods", [])),
                ("photo_spot", stop.get("photoSpots", [])),
                ("shopping", stop.get("shoppingItems", [])),
                ("activity", stop.get("activities", [])),
            ]
            for extra_cat in stop.get("extraCategories", []):
                category_lists.append(("activity", extra_cat.get("items", [])))

            for kind, items in category_lists:
                registry = seen_items_by_kind[kind]
                for item in items:
                    i_name = str(item.get("name", ""))
                    i_key = normalize_entity_key(i_name)
                    i_loc = normalize_entity_key(str(item.get("locationName", "")))
                    composite = f"{i_key}::{i_loc}" if i_key and i_loc else i_key
                    item_ref = f"{ref}:{kind}:{i_name}"
                    # Check same exact entity+location OR identical item name across stops
                    if i_key and (i_key in registry or composite in registry):
                        prev = registry.get(i_key) or registry.get(composite)
                        issues.append(DuplicateIssue(
                            kind=kind,
                            normalized_key=i_key,
                            description=f"Duplicate {kind} recommendation '{i_name}' ({prev} and {item_ref}).",
                            primary_ref=prev or "",
                            duplicate_ref=item_ref,
                            affected_task_id=task_id,
                            affected_item_name=i_name,
                        ))
                    elif i_key:
                        registry[i_key] = item_ref
                        if composite != i_key:
                            registry[composite] = item_ref
                    check_image(item.get("imageUrl", ""), item_ref, task_id, i_name)

    return issues


def validate_final_itinerary(
    state: OrchestratorState,
    day_plans: list[dict[str, Any]],
    duplicate_issues: list[DuplicateIssue],
) -> dict[str, Any]:
    """Run Final Quality Validation across tasks, categories, timings, dates, and duplicates."""
    all_stops = [stop for day in day_plans for stop in day.get("stops", [])]
    normalized_place_names = [normalize_entity_key(stop.get("name", "")) for stop in all_stops]
    unique_place_count = len({name for name in normalized_place_names if name})
    name_duplicates = max(0, len(normalized_place_names) - unique_place_count)
    place_issue_count = sum(1 for issue in duplicate_issues if issue.kind == "place")
    duplicate_place_count = max(name_duplicates, place_issue_count)

    all_days_within_window = all(
        day.get("plannedTimeMins", 0) <= day.get("availableTimeMins", 0)
        for day in day_plans
    )
    optional_stop_count = sum(1 for stop in all_stops if stop.get("optional"))
    unresearched_tasks = [
        t.place_name for t in state.research_tasks.values()
        if t.status not in {"completed", "partial"}
    ]
    missing_category_stops = [
        stop.get("name", "")
        for stop in all_stops
        if not stop.get("foods") or not stop.get("photoSpots") or not stop.get("shoppingItems")
    ]

    warnings: list[str] = []
    if duplicate_place_count:
        warnings.append(f"{duplicate_place_count} repeated place name(s) were found.")
    non_place_dupes = [issue for issue in duplicate_issues if issue.kind != "place"]
    if non_place_dupes:
        warnings.append(f"{len(non_place_dupes)} remaining recommendation or image duplicate notice(s) could not be replaced after retries.")
    if not all_days_within_window:
        warnings.append("One or more daily schedules exceed their available time window.")
    if optional_stop_count:
        warnings.append(
            f"{optional_stop_count} recommended stop(s) do not fit within the available daily hours and are marked optional."
        )
    if unresearched_tasks:
        warnings.append(
            f"Detailed research was unavailable or incomplete for: {', '.join(unresearched_tasks)}."
        )
    if missing_category_stops:
        warnings.append(
            f"Some recommendation categories had limited verified results for: {', '.join(missing_category_stops[:5])}."
        )
    if state.profile.schedule_conflicts:
        warnings.extend(state.profile.schedule_conflicts)

    return {
        "status": "warnings" if warnings else "passed",
        "uniquePlaceCount": unique_place_count,
        "duplicatePlaceCount": duplicate_place_count,
        "scheduledStopCount": sum(1 for stop in all_stops if not stop.get("optional")),
        "optionalStopCount": optional_stop_count,
        "expectedDayCount": state.profile.days,
        "returnedDayCount": len(day_plans),
        "allDaysWithinWindow": all_days_within_window,
        "warnings": warnings,
    }
