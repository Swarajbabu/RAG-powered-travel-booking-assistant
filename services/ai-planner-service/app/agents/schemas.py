from typing import Literal

from pydantic import BaseModel, Field


class CostRange(BaseModel):
    lowInr: int = Field(ge=0, le=1000000)
    highInr: int = Field(ge=0, le=1000000)


class DiscoveryCandidate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    category: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=600)
    bestTimeOfDay: Literal["morning", "afternoon", "evening", "any"] = "any"
    durationMins: int = Field(default=90, ge=15, le=480)
    nearbyArea: str = Field(default="", max_length=160)
    openingHoursHint: str = Field(default="", max_length=160)
    tips: str = Field(default="", max_length=400)
    estimatedCostRange: CostRange


class RecommendationIdea(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    locationName: str = Field(default="", max_length=160)


class ExtraCategoryGroup(BaseModel):
    title: str = Field(min_length=1, max_length=80)
    items: list[RecommendationIdea] = Field(default_factory=list, max_length=2)


class PlaceResearchPayload(BaseModel):
    detailedDescription: str = Field(default="", max_length=800)
    address: str = Field(default="", max_length=220)
    openingHours: str = Field(default="", max_length=160)
    facilities: list[str] = Field(default_factory=list, max_length=6)
    nearbyAttractions: list[str] = Field(default_factory=list, max_length=5)
    whyForYou: str = Field(default="", max_length=400)
    whatToCarry: list[str] = Field(default_factory=list, max_length=6)
    tips: str = Field(default="", max_length=400)
    foods: list[RecommendationIdea] = Field(min_length=2, max_length=3)
    photoSpots: list[RecommendationIdea] = Field(min_length=1, max_length=3)
    shoppingItems: list[RecommendationIdea] = Field(min_length=1, max_length=3)
    activities: list[RecommendationIdea] = Field(default_factory=list, max_length=3)
    extraCategories: list[ExtraCategoryGroup] = Field(default_factory=list, max_length=2)
    estimatedCostRange: CostRange


class MealIdea(BaseModel):
    dayNumber: int = Field(ge=1, le=7)
    mealPeriod: Literal["breakfast", "lunch", "dinner"]
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=500)
    locationName: str = Field(default="", max_length=160)
    estimatedCostRange: CostRange
