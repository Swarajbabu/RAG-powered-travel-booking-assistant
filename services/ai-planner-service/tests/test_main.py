import json

import anyio
import httpx
import pytest
from fastapi import HTTPException

import main
import app.planner as planner
from app.planner import (
    Attraction,
    PlannerOutputError,
    PlannerProviderError,
    ShoppingRecommendation,
    _schedule_stops,
    build_day_counts,
)


VALID_REQUEST = {
    "destination": "Jaipur, India",
    "days": 3,
    "hoursPerDay": 8,
    "countMode": "auto",
    "interests": ["Food", "Photography"],
    "dailyStartTime": "09:00",
    "pace": "auto",
    "travelMode": "walking",
}


async def post_plan(headers, body=VALID_REQUEST):
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post("/plan", headers=headers, json=body)


def test_health_returns_contract_shape():
    assert main.health() == {"status": "ok"}


def test_service_secret_is_required(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")

    with pytest.raises(HTTPException) as error:
        main.verify_service_secret(None)
    assert error.value.status_code == 401
    assert main.verify_service_secret("test-secret") is None


def test_plan_requires_service_secret(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")

    response = anyio.run(post_plan, {})

    assert response.status_code == 401


def test_plan_validates_both_manual_count_modes():
    per_day = {**VALID_REQUEST, "countMode": "per_day", "placesPerDay": 2}
    total = {**VALID_REQUEST, "countMode": "total", "totalPlaces": 5}

    assert build_day_counts(main.PlanRequest.model_validate(per_day)) == [2, 2, 2]
    assert build_day_counts(main.PlanRequest.model_validate(total)) == [2, 2, 1]


def test_auto_count_uses_available_hours_without_assuming_manual_pace():
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 2,
        "countMode": "auto",
    })

    assert build_day_counts(request) == [4, 4]


@pytest.mark.parametrize(
    ("workload_percent", "expected_pace"),
    [(65, "relaxed"), (66, "balanced"), (80, "balanced"), (81, "packed")],
)
def test_auto_pace_classifies_calculated_workload(workload_percent, expected_pace):
    assert planner._classify_pace(workload_percent) == expected_pace


def test_schedule_preserves_visit_duration_and_marks_overflow_optional():
    stops = [
        Attraction(name="Long visit", category="Museum", durationMins=180),
        Attraction(name="Second visit", category="Park", durationMins=60),
    ]

    scheduled, summary = _schedule_stops(
        stops,
        "09:00",
        4,
        [{"distanceKm": 0.0, "travelMins": 0}] * 2,
    )

    assert scheduled[0]["arrivalTime"] == "09:00"
    assert scheduled[0]["durationMins"] == 180
    assert scheduled[0]["optional"] is False
    assert scheduled[1]["arrivalTime"] == ""
    assert scheduled[1]["durationMins"] == 60
    assert scheduled[1]["optional"] is True
    assert summary == {
        "pace": "balanced",
        "visitTimeMins": 180,
        "transitionBufferMins": 0,
        "plannedTimeMins": 180,
        "availableTimeMins": 240,
        "averageVisitMins": 180,
        "workloadPercent": 75,
        "estimatedDistanceKm": 0.0,
        "estimatedTravelMins": 0,
    }


def test_route_estimates_are_included_in_arrivals_and_workload(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", "test-token")

    def handle_route(request):
        assert "/directions/v5/mapbox/walking/" in request.url.path
        return httpx.Response(
            200,
            json={"routes": [{
                "legs": [
                    {"distance": 5000, "duration": 1800},
                ]
            }]},
        )
    transport = httpx.MockTransport(handle_route)
    stops = [
        Attraction(name="First stop", category="Museum", durationMins=60),
        Attraction(name="Second stop", category="Park", durationMins=60),
    ]

    async def build_schedule():
        async with httpx.AsyncClient(transport=transport) as client:
            route_legs, route_available = await planner._route_day(
                client,
                stops,
                [[75.0, 26.0], [75.1, 26.1]],
                "walking",
            )
        return route_legs, route_available

    route_legs, route_available = anyio.run(build_schedule)
    scheduled, summary = _schedule_stops(stops, "09:00", 4, route_legs)

    assert route_available is True
    assert scheduled[1]["arrivalTime"] == "10:50"
    assert scheduled[1]["distanceFromPrevKm"] == 5.0
    assert scheduled[1]["travelMinsFromPrev"] == 30
    assert summary["plannedTimeMins"] == 170
    assert summary["estimatedTravelMins"] == 30
    assert summary["estimatedDistanceKm"] == 5.0
    assert summary["workloadPercent"] == 71
    assert summary["pace"] == "balanced"


@pytest.mark.parametrize(
    "response_payload",
    [
        {"items": [{"item": "Local crafts", "where": "Old market"}]},
        [{"item": "Local crafts", "where": "Old market"}],
    ],
)
def test_agent_prompt_includes_required_json_fields(monkeypatch, response_payload):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-key")
    response_text = json.dumps(response_payload)

    def handle_request(request):
        body = json.loads(request.content)
        prompt = body["contents"][0]["parts"][0]["text"]
        assert '"items"' in prompt
        assert '"item"' in prompt
        assert '"where"' in prompt
        assert '"description"' in prompt
        return httpx.Response(
            200,
            json={"candidates": [{
                "content": {"parts": [{"text": response_text}]}
            }]},
        )

    async def call_shopping_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle_request)
        ) as client:
            return await planner._call_agent(
                client,
                "shopping",
                "Recommend locally associated items.",
                "{}",
                1,
                ShoppingRecommendation,
            )

    result = anyio.run(call_shopping_agent)

    assert result[0]["item"] == "Local crafts"


def test_agent_provider_http_status_is_reported(monkeypatch):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-key")

    def rate_limited_response(request):
        assert "generateContent" in request.url.path
        return httpx.Response(429)

    async def call_rate_limited_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(rate_limited_response)
        ) as client:
            return await planner._call_agent(
                client,
                "food",
                "Recommend local food.",
                "{}",
                1,
                planner.FoodRecommendation,
            )

    with pytest.raises(PlannerProviderError) as error:
        anyio.run(call_rate_limited_agent)

    assert str(error.value) == "The food recommendation agent returned HTTP 429."


def test_agent_retries_a_transient_connection_failure(monkeypatch):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-key")
    attempts = 0

    def recover_after_connection_error(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise httpx.ConnectError("connection reset", request=request)
        return httpx.Response(
            200,
            json={"candidates": [{
                "content": {
                    "parts": [{
                        "text": json.dumps({"items": [{"name": "Local food"}]})
                    }]
                }
            }]},
        )

    async def call_food_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(recover_after_connection_error)
        ) as client:
            return await planner._call_agent(
                client,
                "food",
                "Recommend local food.",
                "{}",
                1,
                planner.FoodRecommendation,
            )

    items = anyio.run(call_food_agent)

    assert attempts == 2
    assert items[0]["name"] == "Local food"


def test_agent_timeout_is_reported_without_repeating_the_request(monkeypatch):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-key")
    attempts = 0

    def time_out(request):
        nonlocal attempts
        attempts += 1
        raise httpx.ReadTimeout("response timed out", request=request)

    async def call_food_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(time_out)
        ) as client:
            return await planner._call_agent(
                client,
                "food",
                "Recommend local food.",
                "{}",
                1,
                planner.FoodRecommendation,
            )

    with pytest.raises(PlannerProviderError) as error:
        anyio.run(call_food_agent)

    assert attempts == 1
    assert str(error.value) == (
        "The food recommendation agent timed out while waiting for Gemini. Please try again."
    )


def test_invalid_agent_item_reports_role_and_missing_field(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", None)

    async def fake_agent(*agent_args):
        role = agent_args[1]
        expected_count = agent_args[4]
        if role == "shopping":
            return [{"name": "Local crafts"} for _ in range(expected_count)]
        if role == "attractions":
            return [{
                "name": "City Palace",
                "category": "Heritage",
                "durationMins": 60,
            }]
        if role == "food":
            return [{"name": "Local food"} for _ in range(expected_count)]
        return [{"name": "Photo spot"} for _ in range(expected_count)]

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 1,
        "hoursPerDay": 2,
    })

    with pytest.raises(PlannerOutputError) as error:
        anyio.run(planner.generate_itinerary, request)

    assert str(error.value) == (
        "The shopping recommendation agent returned invalid item 1: "
        "missing required field(s): item."
    )


def test_plan_rejects_count_mode_without_count(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")
    body = {**VALID_REQUEST, "countMode": "per_day"}

    response = anyio.run(post_plan, {"X-Service-Secret": "test-secret"}, body)

    assert response.status_code == 422


def test_generator_runs_specialists_and_distributes_total_places(monkeypatch):
    roles = []
    monkeypatch.setattr(planner, "MAP_TOKEN", None)

    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        assert isinstance(client, httpx.AsyncClient)
        assert instructions
        assert '"Jaipur, India"' in request_data
        assert item_type
        roles.append(role)
        if role == "attractions":
            return [{
                "name": f"Attraction {index}",
                "category": "Sightseeing",
                "description": "A suggested place.",
                "bestTimeOfDay": "morning",
                "durationMins": 60,
                "tips": "Check current details."
            } for index in range(expected_count)]
        if role == "food":
            return [{
                "name": f"Food place {index}",
                "dish": "Local dish",
                "description": "A food suggestion."
            } for index in range(expected_count)]
        if role == "shopping":
            return [{
                "item": f"Local item {index}",
                "where": "Local market",
                "description": "A shopping suggestion."
            } for index in range(expected_count)]
        return [{
            "name": f"Photo spot {index}",
            "tip": "Be respectful when taking photos.",
            "bestTimeOfDay": "evening"
        } for index in range(expected_count)]

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "countMode": "total",
        "totalPlaces": 5,
    })

    result = anyio.run(planner.generate_itinerary, request)

    assert set(roles) == {"attractions", "food", "shopping", "photography"}
    assert [len(day["stops"]) for day in result["dayPlans"]] == [2, 2, 1]
    assert result["paceSelection"] == "auto"
    assert result["pace"] == "relaxed"
    assert result["averageVisitMins"] == 60
    assert result["dayPlans"][0]["plannedTimeMins"] == 140
    assert result["dayPlans"][0]["workloadPercent"] == 29
    assert all(day["foodRecommendations"] for day in result["dayPlans"])
    assert result["dayPlans"][0]["stops"][0]["coordinates"] is None
    assert result["dayPlans"][0]["stops"][0]["images"] == []


def test_plan_endpoint_returns_typed_day_content(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")

    async def fake_generate_itinerary(request):
        assert request.destination == "Jaipur, India"
        return {
            "destination": "Jaipur, India",
            "startCoordinates": None,
            "days": 1,
            "dailyStartTime": "09:00",
            "dailyHours": 8,
            "pace": "relaxed",
            "paceSelection": "auto",
            "travelMode": "walking",
            "interests": ["Food"],
            "countMode": "auto",
            "placesPerDay": None,
            "totalPlaces": None,
            "startDate": None,
            "dailyBudget": None,
            "sourceProvider": "gemini",
            "generatedContentNotice": "AI suggestions.",
            "warnings": [],
            "totalDistanceKm": 0,
            "totalTravelMins": 0,
            "averageVisitMins": 90,
            "dayPlans": [{
                "dayNumber": 1,
                "theme": "Local highlights",
                "pace": "relaxed",
                "visitTimeMins": 90,
                "transitionBufferMins": 0,
                "plannedTimeMins": 90,
                "availableTimeMins": 480,
                "averageVisitMins": 90,
                "workloadPercent": 19,
                "estimatedDistanceKm": 0,
                "estimatedTravelMins": 0,
                "stops": [{
                    "order": 1,
                    "name": "City Palace",
                    "category": "Heritage",
                    "description": "A suggested stop.",
                    "coordinates": None,
                    "coordinateSource": None,
                    "images": [],
                    "bestTimeOfDay": "morning",
                    "arrivalTime": "09:00",
                    "durationMins": 90,
                    "optional": False,
                    "distanceFromPrevKm": 0,
                    "travelMinsFromPrev": 0,
                    "tips": "Check current details."
                }],
                "foodRecommendations": [{
                    "name": "Local food",
                    "dish": "Dal baati churma",
                    "description": "A food suggestion."
                }],
                "shoppingRecommendations": [{
                    "item": "Handicrafts",
                    "where": "Local markets",
                    "description": "A shopping suggestion."
                }],
                "photoSpots": [{
                    "name": "Old City",
                    "tip": "Be respectful when taking photos.",
                    "bestTimeOfDay": "evening"
                }]
            }]
        }

    monkeypatch.setattr(main, "generate_itinerary", fake_generate_itinerary)
    response = anyio.run(post_plan, {"X-Service-Secret": "test-secret"})

    assert response.status_code == 200
    result = response.json()
    assert result["paceSelection"] == "auto"
    assert result["dayPlans"][0]["plannedTimeMins"] == 90
    assert result["dayPlans"][0]["foodRecommendations"][0]["dish"] == "Dal baati churma"
    assert result["dayPlans"][0]["photoSpots"][0]["name"] == "Old City"


def test_plan_reports_missing_gemini_configuration(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")
    monkeypatch.setattr(planner, "GEMINI_API_KEY", None)

    response = anyio.run(post_plan, {"X-Service-Secret": "test-secret"})

    assert response.status_code == 503
    assert response.json()["detail"] == "GEMINI_API_KEY is not configured."
