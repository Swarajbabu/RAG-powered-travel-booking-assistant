import asyncio
from typing import Any

import httpx

from ..media import build_directions_url, placeholder_image
from ..state import CandidatePlace, OrchestratorState, TravelProfile
from .schemas import MealIdea


def format_candidate_to_attraction(candidate: CandidatePlace, planner_mod):
    """Convert a CandidatePlace into a planner Attraction schema instance."""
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


async def compute_day_routes(
    client: httpx.AsyncClient,
    planner_mod,
    day_candidate_groups: list[list[CandidatePlace]],
    travel_mode: str,
) -> list[tuple[list[dict[str, Any]], bool]]:
    """Route & Schedule Agent: compute Mapbox route estimates for each day's stops."""
    return list(
        await asyncio.gather(
            *(
                planner_mod._route_day(
                    client,
                    [format_candidate_to_attraction(c, planner_mod) for c in day_cands],
                    [list(c.coordinates) if c.coordinates else None for c in day_cands],
                    travel_mode,
                )
                for day_cands in day_candidate_groups
            )
        )
    )


def _to_recommendation_payload(
    item_dict: dict[str, Any],
    rec_type: str,
    profile: TravelProfile,
) -> dict[str, Any]:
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


def build_day_plans(
    planner_mod,
    state: OrchestratorState,
    profile: TravelProfile,
    day_candidate_groups: list[list[CandidatePlace]],
    route_results: list[tuple[list[dict[str, Any]], bool]],
    meals_by_day: dict[int, list[MealIdea]],
) -> list[dict[str, Any]]:
    """Materialize structured day_plans from state, candidates, research tasks, routes, and meals."""
    built_days: list[dict[str, Any]] = []
    for day_idx, day_cands in enumerate(day_candidate_groups, start=1):
        attractions = [format_candidate_to_attraction(c, planner_mod) for c in day_cands]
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
            stop["openingHours"] = (
                res.get("openingHours")
                or cand.opening_hours
                or "Verify hours locally before visiting"
            )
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

            stop["foods"] = [
                _to_recommendation_payload(item, "food", profile)
                for item in res.get("foods", [])
            ]
            stop["photoSpots"] = [
                _to_recommendation_payload(item, "photo_spot", profile)
                for item in res.get("photoSpots", [])
            ]
            stop["shoppingItems"] = [
                _to_recommendation_payload(item, "local_favorite", profile)
                for item in res.get("shoppingItems", [])
            ]
            stop["localFavorites"] = list(stop["shoppingItems"])
            stop["activities"] = [
                _to_recommendation_payload(item, "activity", profile)
                for item in res.get("activities", [])
            ]
            stop["extraCategories"] = [
                {
                    "title": grp["title"],
                    "items": [
                        _to_recommendation_payload(item, "activity", profile)
                        for item in grp.get("items", [])
                    ],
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
                day_photos.append({
                    "name": p["name"],
                    "tip": p["description"],
                    "bestTimeOfDay": cand.best_time_of_day,
                })
            for s in stop["shoppingItems"]:
                day_shopping.append({
                    "item": s["name"],
                    "where": s["locationName"],
                    "description": s["description"],
                })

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
                "directionsUrl": build_directions_url(
                    meal.name, profile.destination, profile.travel_mode, None, loc
                ),
                "mealPeriod": meal.mealPeriod,
                "estimatedCostRange": {
                    **meal.estimatedCostRange.model_dump(),
                    "label": "AI-generated estimate per person for this meal; not a verified price.",
                },
            })

        cost_items = [
            s["estimatedCostRange"]
            for s in scheduled_stops
            if not s["optional"] and s.get("estimatedCostRange")
        ] + [m["estimatedCostRange"] for m in day_meals_payload]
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
