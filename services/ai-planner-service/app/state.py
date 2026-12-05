import math
import re
import uuid
from datetime import date, timedelta
from typing import Any, Literal
from urllib.parse import urlsplit, urlunsplit

from pydantic import BaseModel, Field


GENERIC_STOP_WORDS = frozenset({
    "the", "of", "at", "in", "on", "and", "near", "to", "with", "for", "a", "an",
    "local", "famous", "best", "street", "market", "area", "district", "spot", "shop",
})


def normalize_entity_key(value: str) -> str:
    """Normalize a place, dish, or recommendation name for fuzzy deduplication."""
    cleaned = re.sub(r"[^\w\s]", " ", (value or "").casefold(), flags=re.UNICODE)
    tokens = [
        tok for tok in cleaned.split()
        if tok and tok not in GENERIC_STOP_WORDS
    ]
    if not tokens:
        return " ".join((value or "").casefold().split())
    return " ".join(tokens)


def normalize_image_key(url: str) -> str:
    if not url:
        return ""
    parsed = urlsplit(str(url).strip())
    return urlunsplit((parsed.scheme.lower(), parsed.netloc.lower(), parsed.path, "", ""))


def haversine_km(coord_a: list[float] | tuple[float, float] | None, coord_b: list[float] | tuple[float, float] | None) -> float | None:
    if not coord_a or not coord_b or len(coord_a) != 2 or len(coord_b) != 2:
        return None
    lon1, lat1 = float(coord_a[0]), float(coord_a[1])
    lon2, lat2 = float(coord_b[0]), float(coord_b[1])
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


class TravelProfile(BaseModel):
    destination: str
    days: int
    hours_per_day: float
    daily_start_time: str
    travel_mode: Literal["driving", "walking", "transit"]
    pace: Literal["auto", "relaxed", "balanced", "packed"]
    count_mode: Literal["auto", "per_day", "total"]
    places_per_day: int | None = None
    total_places: int | None = None
    start_date: date | None = None
    day_dates: list[str] = Field(default_factory=list)
    daily_budget: float | None = None
    food_preference: str = ""
    starting_area: str = ""
    interests: list[str] = Field(default_factory=list)
    day_targets: list[int] = Field(default_factory=list)
    schedule_conflicts: list[str] = Field(default_factory=list)


def compute_day_dates(start_date: date | None, days: int) -> list[str]:
    if not start_date:
        return []
    return [(start_date + timedelta(days=idx)).isoformat() for idx in range(days)]


class CandidatePlace(BaseModel):
    place_id: str
    name: str
    category: str
    description: str = ""
    address: str = ""
    coordinates: tuple[float, float] | None = None
    coordinate_source: Literal["mapbox_geocoding"] | None = None
    opening_hours: str = ""
    best_time_of_day: Literal["morning", "afternoon", "evening", "any"] = "any"
    estimated_duration_mins: int = 90
    entry_fee_low_inr: int = 0
    entry_fee_high_inr: int = 300
    tips: str = ""
    popularity_score: float = 0.8
    nearby_attractions: list[str] = Field(default_factory=list)
    source_provider: str = "groq"


class ResearchTaskState(BaseModel):
    task_id: str
    worker_id: str = ""
    place_id: str
    place_name: str
    day_number: int
    order: int
    coordinates: tuple[float, float] | None = None
    nearby_context: str = ""
    visit_time: str = ""
    available_duration_mins: int = 90
    interests: list[str] = Field(default_factory=list)
    required_categories: list[str] = Field(
        default_factory=lambda: ["place_details", "food", "shopping", "photography", "activities"]
    )
    status: Literal["pending", "running", "completed", "partial", "failed", "retrying"] = "pending"
    retry_count: int = 0
    error_reason: str = ""
    result: dict[str, Any] = Field(default_factory=dict)


class ImageRegistryEntry(BaseModel):
    image_id: str
    image_url: str
    source_url: str = ""
    provider: str = ""
    verified_accessible: bool = True
    assigned_task_id: str = ""
    assigned_item_name: str = ""


class DuplicateIssue(BaseModel):
    kind: Literal["place", "meal", "food", "shopping", "photo_spot", "activity", "image"]
    normalized_key: str
    description: str
    primary_ref: str
    duplicate_ref: str
    affected_task_id: str = ""
    affected_item_name: str = ""


class OrchestrationCheckpoint(BaseModel):
    phase: str
    timestamp_ms: int
    completed_tasks: int = 0
    pending_tasks: int = 0
    failed_tasks: int = 0
    note: str = ""


class OrchestratorState(BaseModel):
    trip_id: str = Field(default_factory=lambda: uuid.uuid4().hex[:16])
    profile: TravelProfile
    candidates: list[CandidatePlace] = Field(default_factory=list)
    selected_places: list[CandidatePlace] = Field(default_factory=list)
    day_assignments: dict[int, list[str]] = Field(default_factory=dict)
    research_tasks: dict[str, ResearchTaskState] = Field(default_factory=dict)
    meals: list[dict[str, Any]] = Field(default_factory=list)
    image_registry: dict[str, ImageRegistryEntry] = Field(default_factory=dict)
    duplicate_issues: list[DuplicateIssue] = Field(default_factory=list)
    duplicate_corrections: int = 0
    backtrack_count: int = 0
    max_backtracks: int = 2
    max_worker_retries: int = 4
    current_phase: str = "init"
    checkpoints: list[OrchestrationCheckpoint] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    agent_trace: list[dict[str, Any]] = Field(default_factory=list)
    source_providers: set[str] = Field(default_factory=set)
    history: list[str] = Field(default_factory=list)

    def snapshot_checkpoint(self, phase: str, elapsed_ms: int, note: str = "") -> None:
        self.current_phase = phase
        tasks = list(self.research_tasks.values())
        completed = sum(1 for t in tasks if t.status in {"completed", "partial"})
        failed = sum(1 for t in tasks if t.status == "failed")
        pending = len(tasks) - completed - failed
        self.checkpoints.append(OrchestrationCheckpoint(
            phase=phase,
            timestamp_ms=elapsed_ms,
            completed_tasks=completed,
            pending_tasks=pending,
            failed_tasks=failed,
            note=note,
        ))
        self.history.append(f"{phase}: {note}" if note else phase)

    def task_counters(self) -> dict[str, Any]:
        tasks = list(self.research_tasks.values())
        running_tasks = [t for t in tasks if t.status in {"running", "retrying"}]
        return {
            "totalPlaces": len(tasks),
            "completedPlaces": sum(1 for t in tasks if t.status in {"completed", "partial"}),
            "runningPlaces": len(running_tasks),
            "pendingPlaces": sum(1 for t in tasks if t.status == "pending"),
            "failedPlaces": sum(1 for t in tasks if t.status == "failed"),
            "activePlaceNames": [t.place_name for t in running_tasks][:4],
            "activeWorkers": [
                {
                    "workerId": t.worker_id or "worker",
                    "placeName": t.place_name,
                    "dayNumber": t.day_number,
                    "status": t.status,
                }
                for t in running_tasks
            ][:4],
            "duplicateCorrections": self.duplicate_corrections,
            "backtrackCount": self.backtrack_count,
        }
