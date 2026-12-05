from ..state import CandidatePlace, TravelProfile, haversine_km


def score_candidate(
    candidate: CandidatePlace,
    profile: TravelProfile,
    start_coords: list[float] | None,
) -> float:
    """Score a candidate attraction based on popularity, interests, budget, and proximity."""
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


def cluster_places_by_day(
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


def select_and_cluster_places(
    candidates: list[CandidatePlace],
    profile: TravelProfile,
    start_coords: list[float] | None,
    total_stops_needed: int,
) -> tuple[list[CandidatePlace], list[list[CandidatePlace]]]:
    """Selection & Clustering Agent: rank candidates, pick top stops, and cluster per day."""
    ranked = sorted(
        candidates,
        key=lambda cand: score_candidate(cand, profile, start_coords),
        reverse=True,
    )
    selected_places = ranked[:total_stops_needed]
    day_candidate_groups = cluster_places_by_day(
        selected_places, profile.day_targets, start_coords
    )
    return selected_places, day_candidate_groups
