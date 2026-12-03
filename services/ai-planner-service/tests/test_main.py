import asyncio
import json

import anyio
import httpx
import pytest
from fastapi import HTTPException

import main
import app.planner as planner
from app.media import (
    PLACEHOLDER_IMAGE_URL,
    build_directions_url,
    find_wikimedia_image,
    resolve_image,
)
from app.planner import (
    Attraction,
    EnrichedAttraction,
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


def test_directions_urls_use_mapbox_coordinate_order_and_search_fallback():
    coordinate_url = build_directions_url(
        "City Palace", "Jaipur, India", "walking", [75.8267, 26.9239]
    )
    search_url = build_directions_url(
        "Local cafe", "Jaipur, India", "driving", location_name="Old Market"
    )

    assert "destination=26.9239%2C75.8267" in coordinate_url
    assert "travelmode=walking" in coordinate_url
    assert "destination=Old+Market%2C+Local+cafe%2C+Jaipur%2C+India" in search_url


def test_wikimedia_image_lookup_returns_license_credit_and_safe_placeholder():
    def handle_image_search(request):
        assert "github.com/Swarajbabu/" in request.headers["user-agent"]
        assert request.url.params["iiurlwidth"] == "500"
        assert request.url.params["gsrsearch"] == "City Palace Jaipur"
        assert request.url.params["gsrlimit"] == "8"
        return httpx.Response(
            200,
            json={
                "query": {
                    "pages": {
                        "123": {
                            "title": "File:City Palace.jpg",
                            "imageinfo": [{
                                "thumburl": "https://thumb.wikimedia.org/example.jpg",
                                "extmetadata": {
                                    "Artist": {"value": "<a>Example Artist</a>"},
                                    "LicenseShortName": {"value": "CC BY-SA"},
                                },
                            }],
                        }
                    }
                }
            },
        )

    async def lookup():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle_image_search)
        ) as client:
            return await find_wikimedia_image(
                client, "City Palace", "Jaipur", asyncio.Semaphore(1)
            )

    image = anyio.run(lookup)

    assert image == {
        "imageUrl": "https://thumb.wikimedia.org/example.jpg",
        "imageCredit": "Wikimedia Commons · Example Artist · CC BY-SA",
        "imageCreditUrl": "https://commons.wikimedia.org/wiki/File:City_Palace.jpg",
    }

    def handle_empty_search(request):
        return httpx.Response(200, json={"query": {"pages": {}}})

    async def lookup_fallback():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle_empty_search)
        ) as client:
            return await resolve_image(
                client, "No image", "Jaipur", asyncio.Semaphore(1)
            )

    fallback, used_placeholder = anyio.run(lookup_fallback)
    assert fallback["imageUrl"] == PLACEHOLDER_IMAGE_URL
    assert used_placeholder is True


def test_wikimedia_lookup_retries_with_clean_place_name_and_rejects_generic_image():
    queries = []

    def image_page(title, image_url):
        return {
            "title": title,
            "imageinfo": [{
                "thumburl": image_url,
                "mime": "image/jpeg",
                "extmetadata": {},
            }],
        }

    def handle_image_search(request):
        query = request.url.params["gsrsearch"]
        queries.append(query)
        if query == "Rohtang Pass Manali India":
            page = image_page(
                "File:Clear Sky in Manali India.jpg",
                "https://thumb.wikimedia.org/manali.jpg",
            )
        else:
            page = image_page(
                "File:Rohtang Pass from Manali.jpg",
                "https://thumb.wikimedia.org/rohtang.jpg",
            )
        return httpx.Response(200, json={"query": {"pages": {"1": page}}})

    async def lookup():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle_image_search)
        ) as client:
            return await find_wikimedia_image(
                client, "Rohtang Pass Trek", "Manali, India", asyncio.Semaphore(1)
            )

    image = anyio.run(lookup)

    assert queries == ["Rohtang Pass Manali India", "Rohtang Pass"]
    assert image["imageUrl"] == "https://thumb.wikimedia.org/rohtang.jpg"


def test_image_resolution_reserves_distinct_photos_for_itinerary_stops():
    def image_page(title, image_url):
        return {
            "title": title,
            "imageinfo": [{
                "thumburl": image_url,
                "mime": "image/jpeg",
                "extmetadata": {},
            }],
        }

    def handle_image_search(_request):
        return httpx.Response(200, json={"query": {"pages": {
            "1": image_page(
                "File:Rohtang Pass 1.jpg", "https://thumb.wikimedia.org/rohtang-1.jpg"
            ),
            "2": image_page(
                "File:Rohtang Pass 2.jpg", "https://thumb.wikimedia.org/rohtang-2.jpg"
            ),
        }}})

    async def lookup():
        reserved_urls = set()
        reservation_lock = asyncio.Lock()
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle_image_search)
        ) as client:
            return await asyncio.gather(*(
                resolve_image(
                    client,
                    "Rohtang Pass",
                    "Manali, India",
                    asyncio.Semaphore(2),
                    reserved_urls,
                    reservation_lock,
                )
                for _ in range(2)
            ))

    results = anyio.run(lookup)

    assert {image["imageUrl"] for image, _ in results} == {
        "https://thumb.wikimedia.org/rohtang-1.jpg",
        "https://thumb.wikimedia.org/rohtang-2.jpg",
    }
    assert all(not used_placeholder for _, used_placeholder in results)


def test_enriched_attraction_schema_inlines_nested_groq_types():
    schema = planner._strict_response_schema(
        EnrichedAttraction.model_json_schema()
    )
    serialized = json.dumps(schema)

    assert '"$ref"' not in serialized
    assert '"$defs"' not in serialized
    assert schema["properties"]["foods"]["items"]["properties"]["locationName"]


def test_cost_range_rejects_inverted_bounds():
    with pytest.raises(ValueError, match="highInr"):
        planner.CostRange.model_validate({"lowInr": 500, "highInr": 100})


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


def test_plan_forwards_progress_using_service_secret(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")
    sent_callbacks = []

    class FakeResponse:
        def raise_for_status(self):
            return None

    class FakeProgressClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc_value, traceback):
            return None

        async def post(self, url, headers, json):
            sent_callbacks.append((url, headers, json))
            return FakeResponse()

    async def fake_generate_itinerary(request, progress_callback):
        await progress_callback({
            "stage": "place_meal_recommendations",
            "status": "running",
            "progressPercent": 12,
            "message": "Generating suggestions.",
        })
        return {"result": "ready"}

    monkeypatch.setattr(main.httpx, "AsyncClient", lambda timeout: FakeProgressClient())
    monkeypatch.setattr(main, "generate_itinerary", fake_generate_itinerary)
    request = main.PlanRequest.model_validate(VALID_REQUEST)

    result = anyio.run(
        main.create_plan,
        request,
        "test-secret",
        "http://core-app/internal/itinerary-progress",
        "a" * 24,
    )

    assert result == {"result": "ready"}
    assert sent_callbacks == [(
        "http://core-app/internal/itinerary-progress",
        {"X-Service-Secret": "test-secret"},
        {
            "jobId": "a" * 24,
            "stage": "place_meal_recommendations",
            "status": "running",
            "progressPercent": 12,
            "message": "Generating suggestions.",
        },
    )]


def test_plan_rejects_an_incomplete_progress_callback_pair(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")

    response = anyio.run(
        post_plan,
        {
            "X-Service-Secret": "test-secret",
            "X-Progress-Job-Id": "a" * 24,
        },
    )

    assert response.status_code == 400
    assert response.json()["detail"] == "Both progress callback headers must be provided together."


def test_plan_validates_both_manual_count_modes():
    per_day = {**VALID_REQUEST, "countMode": "per_day", "placesPerDay": 2}
    total = {**VALID_REQUEST, "countMode": "total", "totalPlaces": 5}

    assert build_day_counts(main.PlanRequest.model_validate(per_day)) == [2, 2, 2]
    assert build_day_counts(main.PlanRequest.model_validate(total)) == [2, 2, 1]


def test_plan_request_enforces_form_bounds_and_optional_preferences():
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 7,
        "hoursPerDay": 3,
        "dailyStartTime": "21:00",
        "foodPreference": "  vegetarian  ",
        "startingArea": "  Assi Ghat  ",
        "interests": [],
    })

    assert request.foodPreference == "vegetarian"
    assert request.startingArea == "Assi Ghat"
    assert request.interests == []

    invalid_requests = [
        {"days": 8},
        {"hoursPerDay": 2},
        {"hoursPerDay": 14.5},
        {"countMode": "per_day", "placesPerDay": 1},
        {"countMode": "total", "totalPlaces": 57},
        {"dailyStartTime": "21:01"},
    ]
    for changes in invalid_requests:
        with pytest.raises(ValueError):
            main.PlanRequest.model_validate({**VALID_REQUEST, **changes})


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
    assert scheduled[0]["endTime"] == "12:00"
    assert scheduled[0]["durationMins"] == 180
    assert scheduled[0]["optional"] is False
    assert scheduled[1]["arrivalTime"] == ""
    assert scheduled[1]["endTime"] == ""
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


def test_route_keeps_estimates_for_adjacent_known_stops(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", "test-token")
    stops = [Attraction(name=f"Stop {i}", category="Museum") for i in range(4)]

    def handle_route(request):
        assert request.url.path.endswith("/75.1,26.1;75.2,26.2")
        return httpx.Response(200, json={
            "routes": [{"legs": [{"distance": 2000, "duration": 600}]}],
        })

    async def route_day():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_route)) as client:
            return await planner._route_day(
                client, stops, [[75.0, 26.0], None, [75.1, 26.1], [75.2, 26.2]], "driving"
            )

    legs, complete = anyio.run(route_day)
    assert complete is False
    assert [leg["travelMins"] for leg in legs] == [0, 0, 0, 10]
    assert legs[3]["distanceKm"] == 2.0


@pytest.mark.parametrize(
    "response_payload",
    [
        {"items": [{"item": "Local crafts", "where": "Old market"}]},
        [{"item": "Local crafts", "where": "Old market"}],
    ],
)
def test_agent_requests_groq_structured_output(monkeypatch, response_payload):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    response_text = json.dumps(response_payload)

    def handle_request(request):
        body = json.loads(request.content)
        assert request.url.host == "api.groq.com"
        assert request.headers["authorization"] == "Bearer test-key"
        assert body["model"] == planner.GROQ_MODEL
        response_format = body["response_format"]
        assert response_format["type"] == "json_schema"
        assert response_format["json_schema"]["strict"] is True
        schema = response_format["json_schema"]["schema"]
        assert schema["required"] == ["items"]
        assert schema["additionalProperties"] is False
        items_schema = schema["properties"]["items"]
        assert items_schema["minItems"] == items_schema["maxItems"] == 1
        assert set(items_schema["items"]["required"]) == {
            "item", "where", "description",
        }
        assert items_schema["items"]["additionalProperties"] is False
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": response_text, "reasoning": "Internal reasoning"}}]},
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


@pytest.mark.parametrize(
    ("stop_count", "minimum_budget", "content"),
    [(4, 4096, '{"items": ['), (56, 20000, None)],
)
def test_attractions_budget_and_truncated_response(monkeypatch, stop_count, minimum_budget, content):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")

    def handle_request(request):
        body = json.loads(request.content)
        assert body["max_completion_tokens"] >= minimum_budget
        return httpx.Response(
            200,
            json={"choices": [{"finish_reason": "length", "message": {"content": content}}]},
        )

    async def call_attractions_agent():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle_request)) as client:
            return await planner._call_agent(
                client,
                "attractions",
                "Recommend attractions with nearby food, photo, and shopping ideas.",
                "{}",
                stop_count,
                planner.EnrichedAttraction,
            )

    with pytest.raises(PlannerOutputError, match="output limit while generating attractions"):
        anyio.run(call_attractions_agent)


def test_agent_provider_http_status_is_reported(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")

    def rate_limited_response(request):
        assert request.url.path == "/openai/v1/chat/completions"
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


@pytest.mark.parametrize("failure", ["connection", 503, "invalid_output"])
def test_agent_retries_transient_provider_failures(monkeypatch, failure):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    attempts = 0

    def recover_after_transient_error(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            if failure == "connection":
                raise httpx.ConnectError("connection reset", request=request)
            if failure == "invalid_output":
                return httpx.Response(400, json={"error": {"code": "json_validate_failed"}})
            return httpx.Response(failure)
        if failure == "invalid_output":
            body = json.loads(request.content)
            assert "Check every required field and item count" in body["messages"][0]["content"]
            assert body["reasoning_effort"] == "medium"
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"items": [{"name": "Local food"}]})}}]},
        )

    async def call_food_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(recover_after_transient_error)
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
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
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
        "The food recommendation agent timed out while waiting for Groq. Please try again."
    )


def test_invalid_agent_item_reports_role_and_missing_field(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", None)

    async def fake_agent(*agent_args):
        role = agent_args[1]
        expected_count = agent_args[4]
        return [{
            "name": "City Palace",
            "category": "Heritage",
            "durationMins": 60,
        } for _ in range(expected_count)]

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 1,
        "hoursPerDay": 3,
    })

    with pytest.raises(PlannerOutputError) as error:
        anyio.run(planner.generate_itinerary, request)

    assert str(error.value) == (
        "The attractions recommendation agent returned invalid item 1: "
        "missing required field(s): estimatedCostRange, foods, photoSpots, shoppingItems."
    )


def test_plan_rejects_count_mode_without_count(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")
    body = {**VALID_REQUEST, "countMode": "per_day"}

    response = anyio.run(post_plan, {"X-Service-Secret": "test-secret"}, body)

    assert response.status_code == 422


def test_generator_enriches_and_distributes_total_places(monkeypatch):
    roles = []
    progress_events = []
    monkeypatch.setattr(planner, "MAP_TOKEN", None)

    async def fake_image(client, name, destination, semaphore, *_):
        return ({
            "imageUrl": "https://upload.wikimedia.org/example.jpg",
            "imageCredit": "Wikimedia Commons · Test Artist · CC BY-SA",
            "imageCreditUrl": "https://commons.wikimedia.org/wiki/File:example.jpg",
        }, False)

    monkeypatch.setattr(planner, "resolve_image", fake_image)

    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        assert isinstance(client, httpx.AsyncClient)
        assert instructions
        assert '"Jaipur, India"' in request_data
        assert '"foodPreference": "vegetarian"' in request_data
        assert '"startingArea": "Old City"' in request_data
        assert item_type
        roles.append(role)
        if role == "attractions":
            return [{
                "name": f"Attraction {index}",
                "category": "Sightseeing",
                "description": "A suggested place.",
                "bestTimeOfDay": "morning",
                "durationMins": 60,
                "tips": "Check current details.",
                "whyForYou": "A good match for the selected interests.",
                "whatToCarry": ["Water"],
                "foods": [
                    {
                        "name": f"Food idea {index}-{food_index}",
                        "description": "A local food suggestion.",
                        "locationName": "Old Market",
                    }
                    for food_index in range(2)
                ],
                "photoSpots": [{
                    "name": f"Photo spot {index}",
                    "description": "A respectful photo opportunity.",
                    "locationName": "Historic district",
                }],
                "shoppingItems": [{
                    "name": f"Local item {index}",
                    "description": "A locally associated item.",
                    "locationName": "Local market",
                }],
                "estimatedCostRange": {"lowInr": 100, "highInr": 200},
            } for index in range(expected_count)]
        if role == "meals":
            periods = ["breakfast", "lunch", "dinner"]
            return [{
                "dayNumber": index // len(periods) + 1,
                "mealPeriod": periods[index % len(periods)],
                "name": f"Meal idea {index}",
                "description": "A meal suggestion.",
                "locationName": "Old Market",
                "estimatedCostRange": {"lowInr": 80, "highInr": 180},
            } for index in range(expected_count)]
        raise AssertionError(f"Unexpected agent role: {role}")

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "countMode": "total",
        "totalPlaces": 5,
        "foodPreference": "vegetarian",
        "startingArea": "Old City",
    })

    async def record_progress(event):
        progress_events.append(event)

    result = anyio.run(planner.generate_itinerary, request, record_progress)

    assert set(roles) == {"attractions", "meals"}
    assert [len(day["stops"]) for day in result["dayPlans"]] == [2, 2, 1]
    assert result["paceSelection"] == "auto"
    assert result["pace"] == "relaxed"
    assert result["averageVisitMins"] == 60
    assert result["dayPlans"][0]["plannedTimeMins"] == 140
    assert result["dayPlans"][0]["workloadPercent"] == 29
    assert all(day["foodRecommendations"] for day in result["dayPlans"])
    assert result["dayPlans"][0]["stops"][0]["coordinates"] is None
    assert result["dayPlans"][0]["stops"][0]["images"] == [
        "https://upload.wikimedia.org/example.jpg"
    ]
    first_stop = result["dayPlans"][0]["stops"][0]
    assert len(first_stop["foods"]) == 2
    assert first_stop["photoSpots"][0]["type"] == "photo_spot"
    assert first_stop["shoppingItems"][0]["locationName"] == "Local market"
    assert first_stop["shoppingItems"][0]["type"] == "local_favorite"
    assert first_stop["localFavorites"][0]["name"] == "Local item 0"
    assert first_stop["whyForYou"]
    assert first_stop["whatToCarry"] == ["Water"]
    assert first_stop["directionsUrl"].startswith("https://www.google.com/maps/dir/?")
    assert first_stop["foods"][0]["directionsUrl"].startswith(
        "https://www.google.com/maps/dir/?"
    )
    assert [meal["mealPeriod"] for meal in result["dayPlans"][0]["meals"]] == [
        "breakfast", "lunch", "dinner"
    ]
    assert result["dayPlans"][0]["estimatedCostRange"]["lowInr"] > 0
    assert result["dayPlans"][0]["estimatedCostRange"]["highInr"] == 2 * 200 + 3 * 180
    assert result["itineraryCheck"]["duplicatePlaceCount"] == 0
    assert result["itineraryCheck"]["allDaysWithinWindow"] is True
    assert [event["stage"] for event in progress_events] == [
        "request_validation",
        "place_meal_recommendations",
        "place_meal_recommendations",
        "map_route_estimates",
        "map_route_estimates",
        "image_enrichment",
        "image_enrichment",
        "schedule_and_estimate_costs",
        "schedule_and_estimate_costs",
    ]
    assert [event["progressPercent"] for event in progress_events] == sorted(
        event["progressPercent"] for event in progress_events
    )
    assert progress_events[3]["status"] == "running"
    assert progress_events[4]["status"] == "unavailable"
    assert {stage["stage"] for stage in result["agentTrace"]} >= {
        "attraction_recommendations",
        "meal_recommendations",
        "weather_and_opening_days",
    }
    assert any("lookup limit was reached" in warning for warning in result["warnings"])


def test_generator_rejects_duplicate_attraction_names(monkeypatch):
    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        if role == "attractions":
            attraction = {
                "name": "Repeated place",
                "category": "Heritage",
                "foods": [
                    {"name": "Food one"},
                    {"name": "Food two"},
                ],
                "photoSpots": [{"name": "Photo opportunity"}],
                "shoppingItems": [{"name": "Local craft"}],
                "estimatedCostRange": {"lowInr": 0, "highInr": 100},
            }
            return [attraction.copy() for _ in range(expected_count)]
        return [{
            "dayNumber": 1,
            "mealPeriod": period,
            "name": f"{period.title()} idea",
            "estimatedCostRange": {"lowInr": 0, "highInr": 100},
        } for period in ["breakfast", "lunch", "dinner"]]

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    request = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 1,
        "hoursPerDay": 4,
        "countMode": "total",
        "totalPlaces": 2,
    })

    with pytest.raises(PlannerOutputError, match="duplicate places"):
        anyio.run(planner.generate_itinerary, request)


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
            "itineraryCheck": {
                "status": "passed",
                "uniquePlaceCount": 1,
                "duplicatePlaceCount": 0,
                "scheduledStopCount": 1,
                "optionalStopCount": 0,
                "expectedDayCount": 1,
                "returnedDayCount": 1,
                "allDaysWithinWindow": True,
                "warnings": [],
            },
            "agentTrace": [{
                "stage": "attraction_recommendations",
                "status": "completed",
                "source": "groq",
                "durationMs": 12,
                "message": "Generated and validated one attraction.",
            }],
            "sourceProvider": "groq",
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
                    "endTime": "10:30",
                    "durationMins": 90,
                    "optional": False,
                    "distanceFromPrevKm": 0,
                    "travelMinsFromPrev": 0,
                    "tips": "Check current details.",
                    "estimatedCostRange": {
                        "lowInr": 100,
                        "highInr": 200,
                        "label": "AI estimate",
                    },
                    "foods": [{
                        "type": "food",
                        "name": "Local cafe",
                        "description": "Try a local dish.",
                        "locationName": "Old Manali"
                    }],
                    "localFavorites": [{
                        "type": "local_favorite",
                        "name": "Handicrafts",
                        "locationName": "Old Market",
                    }]
                }],
                "meals": [{
                    "type": "meal",
                    "name": "Local breakfast",
                    "description": "A suggested breakfast.",
                    "locationName": "Old Manali",
                    "mealPeriod": "breakfast",
                    "estimatedCostRange": {
                        "lowInr": 100,
                        "highInr": 200,
                    },
                }],
                "estimatedCostRange": {"lowInr": 200, "highInr": 400},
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
    assert result["dayPlans"][0]["meals"][0]["mealPeriod"] == "breakfast"
    assert result["dayPlans"][0]["estimatedCostRange"]["highInr"] == 400
    assert result["itineraryCheck"]["status"] == "passed"
    assert result["agentTrace"][0]["durationMs"] == 12
    stop = result["dayPlans"][0]["stops"][0]
    assert stop["foods"][0]["directionsUrl"].startswith("https://www.google.com/maps/dir/?")
    assert stop["foods"][0]["imageUrl"] == "/images/itinerary-placeholder.svg"


def test_plan_reports_missing_groq_configuration(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")
    monkeypatch.setattr(planner, "GROQ_API_KEY", None)

    response = anyio.run(post_plan, {"X-Service-Secret": "test-secret"})

    assert response.status_code == 503
    assert response.json()["detail"] == "GROQ_API_KEY is not configured."


def test_agent_recovers_valid_failed_generation_without_retrying(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    attempts = 0

    def failed_due_to_extra_item(request):
        nonlocal attempts
        attempts += 1
        extra_payload = json.dumps({
            "items": [
                {"name": "Local cafe", "dish": "Filter coffee", "description": "Fresh roast"},
                {"name": "Street stall", "dish": "Vada pav", "description": "Warm snack"},
            ]
        })
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": "json_validate_failed",
                    "failed_generation": extra_payload,
                }
            },
        )

    async def call_food_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(failed_due_to_extra_item)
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

    assert attempts == 1
    assert len(items) == 1
    assert items[0]["name"] == "Local cafe"


def test_agent_switches_to_json_object_on_retry_and_unwraps_named_list(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    attempts = 0

    def switch_to_json_object(request):
        nonlocal attempts
        attempts += 1
        body = json.loads(request.content)
        if attempts == 1:
            assert body["response_format"]["type"] == "json_schema"
            return httpx.Response(400, json={"error": {"code": "json_validate_failed"}})
        assert body["response_format"] == {"type": "json_object"}
        assert body["reasoning_effort"] == "medium"
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"recommendations": [{"name": "Ramen alley"}]})}}]},
        )

    async def call_food_agent():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(switch_to_json_object)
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
    assert items[0]["name"] == "Ramen alley"
