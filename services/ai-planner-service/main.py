from datetime import date, time
from typing import Literal

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

try:
    from .app.config import PLANNER_SERVICE_SECRET
    from .app.planner import (
        PlannerOutputError,
        PlannerProviderError,
        generate_itinerary,
    )
except ImportError:
    from app.config import PLANNER_SERVICE_SECRET
    from app.planner import PlannerOutputError, PlannerProviderError, generate_itinerary


app = FastAPI(title="Wanderlust AI Planner", version="1.0.0")


class PlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    destination: str = Field(min_length=2, max_length=150)
    days: int = Field(ge=1, le=14)
    hoursPerDay: float = Field(ge=2, le=14, default=8)
    countMode: Literal["auto", "per_day", "total"] = "auto"
    placesPerDay: int | None = Field(default=None, ge=1, le=8)
    totalPlaces: int | None = Field(default=None, ge=1, le=84)
    interests: list[str] = Field(default_factory=list, max_length=8)
    dailyStartTime: str = Field(default="09:00", pattern=r"^\d{2}:\d{2}$")
    pace: Literal["auto", "relaxed", "balanced", "packed"] = "auto"
    travelMode: Literal["driving", "walking", "transit"] = "driving"
    startDate: date | None = None
    dailyBudget: float | None = Field(default=None, ge=0, le=10000000)

    @field_validator("dailyStartTime")
    @classmethod
    def validate_daily_start_time(cls, value: str) -> str:
        time.fromisoformat(value)
        return value

    @model_validator(mode="after")
    def validate_place_count(self):
        if self.countMode == "per_day" and self.placesPerDay is None:
            raise ValueError("placesPerDay is required when countMode is per_day.")
        if self.countMode != "per_day" and self.placesPerDay is not None:
            raise ValueError("placesPerDay is only allowed when countMode is per_day.")
        if self.countMode == "total" and self.totalPlaces is None:
            raise ValueError("totalPlaces is required when countMode is total.")
        if self.countMode != "total" and self.totalPlaces is not None:
            raise ValueError("totalPlaces is only allowed when countMode is total.")
        if self.countMode == "total" and self.totalPlaces > self.days * 8:
            raise ValueError("totalPlaces cannot exceed 8 places per day.")
        return self


class StopResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order: int
    name: str
    category: str
    description: str
    coordinates: tuple[float, float] | None
    coordinateSource: Literal["mapbox_geocoding"] | None
    images: list[str]
    bestTimeOfDay: Literal["morning", "afternoon", "evening", "any"]
    arrivalTime: str
    durationMins: int
    optional: bool
    distanceFromPrevKm: float
    travelMinsFromPrev: int
    tips: str


class FoodRecommendationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    dish: str
    description: str


class ShoppingRecommendationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item: str
    where: str
    description: str


class PhotoSpotResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    tip: str
    bestTimeOfDay: Literal["morning", "afternoon", "evening", "any"]


class DayResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    dayNumber: int
    theme: str
    pace: Literal["relaxed", "balanced", "packed"]
    visitTimeMins: int
    transitionBufferMins: int
    plannedTimeMins: int
    availableTimeMins: int
    averageVisitMins: int
    workloadPercent: int
    estimatedDistanceKm: float
    estimatedTravelMins: int
    stops: list[StopResponse]
    foodRecommendations: list[FoodRecommendationResponse]
    shoppingRecommendations: list[ShoppingRecommendationResponse]
    photoSpots: list[PhotoSpotResponse]


class PlanResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    destination: str
    startCoordinates: tuple[float, float] | None
    days: int
    dailyStartTime: str
    dailyHours: float
    pace: Literal["relaxed", "balanced", "packed"]
    paceSelection: Literal["auto", "relaxed", "balanced", "packed"]
    travelMode: str
    interests: list[str]
    countMode: str
    placesPerDay: int | None
    totalPlaces: int | None
    startDate: str | None
    dailyBudget: float | None
    sourceProvider: Literal["gemini"]
    generatedContentNotice: str
    warnings: list[str]
    totalDistanceKm: float
    totalTravelMins: int
    averageVisitMins: int
    dayPlans: list[DayResponse] = Field(min_length=1, max_length=14)

    @model_validator(mode="after")
    def validate_day_numbers(self):
        if len(self.dayPlans) != self.days:
            raise ValueError("dayPlans must contain one entry for every trip day.")
        if [day.dayNumber for day in self.dayPlans] != list(range(1, self.days + 1)):
            raise ValueError("dayPlans must be numbered sequentially.")
        return self


def verify_service_secret(x_service_secret: str | None) -> None:
    if not PLANNER_SERVICE_SECRET or x_service_secret != PLANNER_SERVICE_SECRET:
        raise HTTPException(status_code=401, detail="Invalid service secret")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/plan", response_model=PlanResponse)
async def create_plan(
    request: PlanRequest,
    x_service_secret: str | None = Header(default=None),
):
    verify_service_secret(x_service_secret)
    try:
        result = await generate_itinerary(request)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except PlannerProviderError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except PlannerOutputError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return result
