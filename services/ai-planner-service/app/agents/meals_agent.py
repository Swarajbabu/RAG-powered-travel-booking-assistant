"""Meals Recommendation Agent.

Purpose:
    Generate and organize distinct daily meal ideas (breakfast, lunch, dinner).
Inputs:
    HTTP client, planner module, serialized request JSON, trip days.
Outputs:
    List of `MealIdea` objects and a per-day mapping `dict[int, list[MealIdea]]`.
Interactions:
    Runs in parallel with `discovery_agent` during initial planning and is
    re-invoked by `dedupe_validation_agent.py` if duplicate meals are detected.
"""

import httpx

from ..prompts import MEALS_RETRY_PROMPT, MEALS_SYSTEM_PROMPT
from .schemas import MealIdea


MEAL_PERIODS = ["breakfast", "lunch", "dinner"]


async def generate_raw_meals(
    client: httpx.AsyncClient,
    planner_mod,
    request_json: str,
    days: int,
    retry_distinct: bool = False,
) -> list[dict]:
    """Meals Recommendation Agent: call LLM to generate daily meal ideas."""
    prompt = MEALS_RETRY_PROMPT if retry_distinct else MEALS_SYSTEM_PROMPT
    return await planner_mod._call_agent(
        client,
        "meals",
        prompt,
        request_json,
        days * len(MEAL_PERIODS),
        MealIdea,
    )


def organize_meals_by_day(
    planner_mod,
    raw_meals: list[dict],
    days: int,
    *,
    strict: bool = True,
) -> tuple[list[MealIdea], dict[int, list[MealIdea]]]:
    """Validate and group generated meal ideas by dayNumber and mealPeriod."""
    parsed_meals = planner_mod._parse_agent_items(
        "meals", raw_meals, days * len(MEAL_PERIODS), MealIdea
    )
    meals_by_day: dict[int, list[MealIdea]] = {d: [] for d in range(1, days + 1)}
    seen_slots: set[tuple[int, str]] = set()
    for meal in parsed_meals:
        slot = (meal.dayNumber, meal.mealPeriod)
        if meal.dayNumber not in meals_by_day or slot in seen_slots:
            msg = "The meals recommendation agent returned duplicate or out-of-range meal periods."
            if strict:
                raise planner_mod.PlannerOutputError(msg)
            raise ValueError(msg)
        seen_slots.add(slot)
        meals_by_day[meal.dayNumber].append(meal)

    for day_list in meals_by_day.values():
        day_list.sort(key=lambda m: MEAL_PERIODS.index(m.mealPeriod))

    return parsed_meals, meals_by_day
