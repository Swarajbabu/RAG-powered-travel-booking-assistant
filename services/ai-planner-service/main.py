import hmac
import logging
import re
from urllib.parse import urlparse
from datetime import date, time, timedelta
from typing import Annotated, Literal

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
import httpx

try:
    from .app.config import PLANNER_PROGRESS_CALLBACK_URL, PLANNER_SERVICE_SECRET
    from .app.media import PLACEHOLDER_IMAGE_URL, build_directions_url
    from .app.planner import (
        PlannerOutputError,
        PlannerProviderError,
        generate_itinerary,
    )
except ImportError:
    from app.config import PLANNER_PROGRESS_CALLBACK_URL, PLANNER_SERVICE_SECRET
    from app.media import PLACEHOLDER_IMAGE_URL, build_directions_url
    from app.planner import PlannerOutputError, PlannerProviderError, generate_itinerary


app = FastAPI(title="Wanderlust AI Planner", version="1.0.0")
logger = logging.getLogger(__name__)


class PlanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    destination: str = Field(min_length=2, max_length=150)
    days: int = Field(ge=1, le=7)
    hoursPerDay: float = Field(ge=3, le=14, default=8)
    countMode: Literal["auto", "per_day", "total"] = "auto"
    placesPerDay: int | None = Field(default=None, ge=2, le=8)
    totalPlaces: int | None = Field(default=None, ge=1, le=56)
    interests: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(default_factory=list, max_length=8)
    dailyStartTime: str = Field(default="09:00", pattern=r"^\d{2}:\d{2}$")
    pace: Literal["auto", "relaxed", "balanced", "packed"] = "auto"
    travelMode: Literal["driving", "walking", "transit"] = "driving"
    startDate: date | None = None
    dailyBudget: float | None = Field(default=None, ge=0, le=10000000)
    foodPreference: str = Field(default="", max_length=160)
    startingArea: str = Field(default="", max_length=150)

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
        start = time.fromisoformat(self.dailyStartTime)
        start_minutes = start.hour * 60 + start.minute
        if start_minutes + self.hoursPerDay * 60 > 24 * 60:
            raise ValueError("Daily start time and exploration hours cannot pass midnight.")
        if self.startDate is not None:
            try:
                _ = self.startDate + timedelta(days=self.days - 1)
            except OverflowError as exc:
                raise ValueError("startDate plus trip days exceeds supported date range.") from exc
        return self


class CostRangeResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    lowInr: int = Field(ge=0, le=1000000)
    highInr: int = Field(ge=0, le=1000000)
    label: str = "AI-generated estimate per person; not a verified price."

    @model_validator(mode="after")
    def validate_range(self):
        if self.highInr < self.lowInr:
            raise ValueError("Cost estimate highInr must be greater than or equal to lowInr.")
        return self


class RecommendationItemResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["place", "food", "photo_spot", "shopping", "local_favorite", "meal", "activity"]
    name: str
    description: str = ""
    locationName: str = ""
    coordinates: tuple[float, float] | None = None
    coordinateSource: Literal["mapbox_geocoding"] | None = None
    imageUrl: str = PLACEHOLDER_IMAGE_URL
    imageCredit: str = "Wanderlust placeholder"
    imageCreditUrl: str = ""
    directionsUrl: str = ""
    mealPeriod: Literal["breakfast", "lunch", "dinner"] | None = None
    estimatedCostRange: CostRangeResponse | None = None


class ExtraCategoryGroupResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str
    items: list[RecommendationItemResponse] = Field(default_factory=list)


class AgentTraceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    stage: str
    status: Literal["completed", "partial", "unavailable"]
    source: Literal["core", "groq", "mapbox", "wikimedia_commons", "photo_providers", "orchestrator"]
    durationMs: int = Field(ge=0)
    message: str


class ItineraryCheckResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["passed", "warnings"]
    uniquePlaceCount: int = Field(ge=0)
    duplicatePlaceCount: int = Field(ge=0)
    scheduledStopCount: int = Field(ge=0)
    optionalStopCount: int = Field(ge=0)
    expectedDayCount: int = Field(ge=1, le=7)
    returnedDayCount: int = Field(ge=0, le=7)
    allDaysWithinWindow: bool
    warnings: list[str] = Field(default_factory=list)


class StopResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["place"] = "place"
    order: int
    name: str
    category: str
    description: str
    coordinates: tuple[float, float] | None
    coordinateSource: Literal["mapbox_geocoding"] | None
    images: list[str]
    bestTimeOfDay: Literal["morning", "afternoon", "evening", "any"]
    arrivalTime: str
    endTime: str = ""
    durationMins: int
    optional: bool
    distanceFromPrevKm: float
    travelMinsFromPrev: int
    tips: str
    locationName: str = ""
    whyForYou: str = ""
    whatToCarry: list[str] = Field(default_factory=list)
    imageUrl: str = PLACEHOLDER_IMAGE_URL
    imageCredit: str = "Wanderlust placeholder"
    imageCreditUrl: str = ""
    directionsUrl: str = ""
    estimatedCostRange: CostRangeResponse
    placeId: str = ""
    researchTaskId: str = ""
    researchStatus: str = ""
    address: str = ""
    openingHours: str = ""
    facilities: list[str] = Field(default_factory=list)
    nearbyAttractions: list[str] = Field(default_factory=list)
    foods: list[RecommendationItemResponse] = Field(default_factory=list)
    photoSpots: list[RecommendationItemResponse] = Field(default_factory=list)
    shoppingItems: list[RecommendationItemResponse] = Field(default_factory=list)
    localFavorites: list[RecommendationItemResponse] = Field(default_factory=list)
    activities: list[RecommendationItemResponse] = Field(default_factory=list)
    extraCategories: list[ExtraCategoryGroupResponse] = Field(default_factory=list)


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
    dateLabel: str = ""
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
    estimatedCostRange: CostRangeResponse
    costEstimateBasis: str = "AI-generated estimate per person; not a verified price."
    meals: list[RecommendationItemResponse] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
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
    foodPreference: str = ""
    startingArea: str = ""
    sourceProvider: Literal["groq", "gemini", "groq+gemini"]
    generatedContentNotice: str
    weatherStatus: Literal["unavailable", "not_checked", "checked"] = "unavailable"
    itineraryCheck: ItineraryCheckResponse
    agentTrace: list[AgentTraceResponse] = Field(default_factory=list)
    orchestrationMeta: dict | None = None
    warnings: list[str]
    totalDistanceKm: float
    totalTravelMins: int
    averageVisitMins: int
    dayPlans: list[DayResponse] = Field(min_length=1, max_length=7)

    @model_validator(mode="after")
    def validate_day_numbers(self):
        if len(self.dayPlans) != self.days:
            raise ValueError("dayPlans must contain one entry for every trip day.")
        if [day.dayNumber for day in self.dayPlans] != list(range(1, self.days + 1)):
            raise ValueError("dayPlans must be numbered sequentially.")
        for day in self.dayPlans:
            for stop in day.stops:
                stop.locationName = stop.locationName or f"{stop.name}, {self.destination}"
                stop.directionsUrl = stop.directionsUrl or build_directions_url(
                    stop.name,
                    self.destination,
                    self.travelMode,
                    stop.coordinates,
                    stop.locationName,
                )
                extra_items = [item for extra in stop.extraCategories for item in extra.items]
                for item in (
                    stop.foods
                    + stop.photoSpots
                    + stop.shoppingItems
                    + stop.localFavorites
                    + stop.activities
                    + extra_items
                    + day.meals
                ):
                    item.locationName = item.locationName or f"{item.name}, {self.destination}"
                    item.directionsUrl = item.directionsUrl or build_directions_url(
                        item.name,
                        self.destination,
                        self.travelMode,
                        item.coordinates,
                        item.locationName,
                    )
        return self


def verify_service_secret(x_service_secret: str | None) -> None:
    if (
        not PLANNER_SERVICE_SECRET
        or not isinstance(x_service_secret, str)
        or not hmac.compare_digest(x_service_secret, PLANNER_SERVICE_SECRET)
    ):
        raise HTTPException(status_code=401, detail="Invalid service secret")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/plan", response_model=PlanResponse)
async def create_plan(
    request: PlanRequest,
    x_service_secret: str | None = Header(default=None),
    x_progress_callback_url: str | None = Header(default=None),
    x_progress_job_id: str | None = Header(default=None),
    x_progress_attempt_id: Annotated[str | None, Header()] = None,
):
    verify_service_secret(x_service_secret)
    if bool(x_progress_callback_url) != bool(x_progress_job_id):
        raise HTTPException(
            status_code=400,
            detail="Both progress callback headers must be provided together.",
        )
    if x_progress_callback_url:
        if not PLANNER_PROGRESS_CALLBACK_URL or x_progress_callback_url != PLANNER_PROGRESS_CALLBACK_URL:
            raise HTTPException(status_code=400, detail="Progress callback URL is not configured for this service.")
        callback = urlparse(PLANNER_PROGRESS_CALLBACK_URL)
        if (
            callback.scheme not in {"http", "https"}
            or not callback.netloc
            or callback.username
            or callback.password
            or callback.fragment
            or len(x_progress_callback_url) > 2048
        ):
            raise HTTPException(
                status_code=400,
                detail="Progress callback URL must be a valid HTTP(S) URL.",
            )
        if not x_progress_job_id or not re.fullmatch(r"[a-fA-F0-9]{24}", x_progress_job_id):
            raise HTTPException(status_code=400, detail="Invalid progress job id.")
        if x_progress_attempt_id is not None and not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", x_progress_attempt_id):
            raise HTTPException(status_code=400, detail="Invalid progress attempt id.")

    try:
        if not x_progress_callback_url:
            result = await generate_itinerary(request)
        else:
            async with httpx.AsyncClient(timeout=2.0) as progress_client:
                async def report_progress(progress: dict) -> None:
                    try:
                        response = await progress_client.post(
                            PLANNER_PROGRESS_CALLBACK_URL,
                            headers={"X-Service-Secret": PLANNER_SERVICE_SECRET},
                            json={
                                **progress, "jobId": x_progress_job_id,
                                **({"attemptId": x_progress_attempt_id} if x_progress_attempt_id else {}),
                            },
                        )
                        response.raise_for_status()
                    except (httpx.HTTPError, ValueError) as error:
                        logger.warning("Planner progress callback failed: %s", error)

                result = await generate_itinerary(
                    request,
                    progress_callback=report_progress,
                )
    except (ValueError, OverflowError) as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except PlannerProviderError as error:
        logger.warning("Planner provider unavailable: %s", error)
        detail = "AI planner provider is temporarily unavailable." if "GROQ_API_KEY" in str(error) else str(error)
        raise HTTPException(status_code=503, detail=detail) from error
    except PlannerOutputError as error:
        logger.warning("Planner output invalid: %s", error)
        raise HTTPException(status_code=502, detail=str(error)) from error
    return result
