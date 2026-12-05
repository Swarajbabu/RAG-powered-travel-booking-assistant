"""Destination Discovery Agent.

Purpose:
    Discover a diverse pool of candidate attractions for the destination.
Inputs:
    HTTP client, planner module, TravelProfile, serialized request JSON, target count.
Outputs:
    Deduplicated list of geocoded `CandidatePlace` objects.
Interactions:
    Called by `orchestrator.py` (initially in parallel with `meals_agent`) and by
    `dedupe_validation_agent.py` when replacing duplicate stops.
"""

import asyncio
import httpx

from ..prompts import DISCOVERY_SYSTEM_PROMPT
from ..state import CandidatePlace, TravelProfile, haversine_km, normalize_entity_key
from .schemas import DiscoveryCandidate


async def discover_candidates(
    client: httpx.AsyncClient,
    planner_mod,
    profile: TravelProfile,
    request_json: str,
    target_count: int,
    exclude_list: list[str] | None = None,
) -> list[CandidatePlace]:
    """Destination Discovery Agent: discover, geocode, and deduplicate candidate attractions."""
    extra_note = (
        f" Avoid duplicating these already-used places: {', '.join(exclude_list)}."
        if exclude_list
        else ""
    )
    raw_candidates = await planner_mod._call_agent(
        client,
        "discovery",
        DISCOVERY_SYSTEM_PROMPT + extra_note,
        request_json,
        target_count,
        DiscoveryCandidate,
    )
    parsed_candidates = planner_mod._parse_agent_items(
        "discovery",
        raw_candidates,
        target_count,
        DiscoveryCandidate,
    )
    geo_sem = asyncio.Semaphore(8)
    coords_list = (
        list(
            await asyncio.gather(
                *(
                    planner_mod._geocode(client, c.name, profile.destination, geo_sem)
                    for c in parsed_candidates
                )
            )
        )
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
        deduped.append(
            CandidatePlace(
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
                source_provider=(
                    f"mapbox+{getattr(raw_candidates, 'provider', 'groq')}"
                    if coords else getattr(raw_candidates, "provider", "groq")
                ),
            )
        )
    return deduped


async def ensure_minimum_candidates(
    client: httpx.AsyncClient,
    planner_mod,
    profile: TravelProfile,
    request_json: str,
    discovered_candidates: list[CandidatePlace],
    total_stops_needed: int,
) -> list[CandidatePlace]:
    """Top up discovered candidates if initial discovery returned fewer than total_stops_needed."""
    if len(discovered_candidates) < total_stops_needed:
        extra_needed = total_stops_needed - len(discovered_candidates) + 2
        extra = await discover_candidates(
            client,
            planner_mod,
            profile,
            request_json,
            target_count=extra_needed,
            exclude_list=[c.name for c in discovered_candidates],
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

    return discovered_candidates
