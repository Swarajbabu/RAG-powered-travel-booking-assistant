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
from app.agents.schemas import PlaceResearchPayload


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


@pytest.fixture(autouse=True)
def disable_external_gemini_fallback(monkeypatch):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", None)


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
    monkeypatch.setattr(main, "PLANNER_PROGRESS_CALLBACK_URL", "http://core-app/internal/itinerary-progress")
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
        "test-generation-attempt",
    )

    assert result == {"result": "ready"}
    assert sent_callbacks == [(
        "http://core-app/internal/itinerary-progress",
        {"X-Service-Secret": "test-secret"},
        {
            "jobId": "a" * 24,
            "attemptId": "test-generation-attempt",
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
    monkeypatch.setattr(planner, "GROQ_RATE_LIMIT_RETRIES", 0)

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


def test_agent_retries_rate_limit_until_provider_window_clears(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    attempts = 0

    def recover_after_rate_limit(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"retry-after": "0"})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": json.dumps({"items": [{"name": "Local food"}]})}}]},
        )

    async def call_food_agent():
        async with httpx.AsyncClient(transport=httpx.MockTransport(recover_after_rate_limit)) as client:
            return await planner._call_agent(
                client, "food", "Recommend local food.", "{}", 1, planner.FoodRecommendation
            )

    items = anyio.run(call_food_agent)
    assert attempts == 2
    assert items[0]["name"] == "Local food"


def test_agent_switches_to_gemini_when_groq_rate_limit_window_is_long(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-groq-key")
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-gemini-key")
    groq_calls = 0
    gemini_calls = 0

    def providers(request):
        nonlocal groq_calls, gemini_calls
        if request.url.host == "api.groq.com":
            groq_calls += 1
            return httpx.Response(429, headers={"retry-after": "120"})
        assert request.url.host == "generativelanguage.googleapis.com"
        assert request.headers["x-goog-api-key"] == "test-gemini-key"
        gemini_calls += 1
        return httpx.Response(
            200,
            json={
                "candidates": [{
                    "content": {"parts": [{"text": json.dumps({"items": [{"name": "Local food"}]})}]}
                }]
            },
        )

    async def call_food_agent():
        async with httpx.AsyncClient(transport=httpx.MockTransport(providers)) as client:
            return await planner._call_agent(
                client, "food", "Recommend local food.", "{}", 1, planner.FoodRecommendation
            )

    items = anyio.run(call_food_agent)
    assert groq_calls == 1
    assert gemini_calls == 1
    assert items[0]["name"] == "Local food"
    assert items.provider == "gemini"


def test_gemini_fallback_rejects_incomplete_structured_output(monkeypatch):
    monkeypatch.setattr(planner, "GEMINI_API_KEY", "test-gemini-key")

    def incomplete_gemini_response(request):
        return httpx.Response(
            200,
            json={
                "candidates": [{
                    "content": {"parts": [{"text": json.dumps({"items": []})}]}
                }]
            },
        )

    async def call_gemini_directly():
        async with httpx.AsyncClient(transport=httpx.MockTransport(incomplete_gemini_response)) as client:
            return await planner._call_gemini_agent(
                client, "food", "Recommend local food.", 1, planner.FoodRecommendation, 512
            )

    with pytest.raises(PlannerOutputError, match="returned 0 of 1 required items"):
        anyio.run(call_gemini_directly)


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


def test_agent_timeout_is_reported_after_bounded_retries(monkeypatch):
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

    assert attempts == planner.GROQ_TRANSIENT_RETRIES + 1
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
        "The discovery recommendation agent returned invalid item 1: "
        "missing required field(s): estimatedCostRange."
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

    async def fake_image(client, name, destination, semaphore, *_, **_kwargs):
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
        if role == "discovery":
            return [{
                "name": f"Attraction {index}",
                "category": "Sightseeing",
                "description": "A suggested place.",
                "bestTimeOfDay": "morning",
                "durationMins": 60,
                "nearbyArea": "Old City",
                "tips": "Check current details.",
                "estimatedCostRange": {"lowInr": 100, "highInr": 200},
            } for index in range(expected_count)]
        if role == "place_research":
            payload_in = json.loads(request_data)
            p_name = payload_in["placeName"]
            idx_num = p_name.split()[-1]
            return [{
                "detailedDescription": f"Detailed guide for {p_name}.",
                "address": f"Old City, {p_name}",
                "openingHours": "Verify locally",
                "facilities": ["Restrooms"],
                "nearbyAttractions": ["City Palace"],
                "whyForYou": "A good match for the selected interests.",
                "whatToCarry": ["Water"],
                "tips": "Check current details.",
                "foods": [
                    {
                        "name": f"Food idea {idx_num}-{food_index}",
                        "description": "A local food suggestion.",
                        "locationName": "Old Market",
                    }
                    for food_index in range(2)
                ],
                "photoSpots": [{
                    "name": f"Photo spot {idx_num}",
                    "description": "A respectful photo opportunity.",
                    "locationName": "Historic district",
                }],
                "shoppingItems": [{
                    "name": f"Local item {idx_num}",
                    "description": "A locally associated item.",
                    "locationName": "Local market",
                }],
                "activities": [{
                    "name": f"Walk tour {idx_num}",
                    "description": "Guided cultural walk.",
                    "locationName": "Old City",
                }],
                "extraCategories": [],
                "estimatedCostRange": {"lowInr": 100, "highInr": 200},
            }]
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

    assert set(roles) == {"discovery", "meals", "place_research"}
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
    assert progress_events[0]["stage"] == "request_validation"
    assert "place_meal_recommendations" in [e["stage"] for e in progress_events]
    assert "map_route_estimates" in [e["stage"] for e in progress_events]
    assert "image_enrichment" in [e["stage"] for e in progress_events]
    assert progress_events[-1]["stage"] == "schedule_and_estimate_costs"
    assert [event["progressPercent"] for event in progress_events] == sorted(
        event["progressPercent"] for event in progress_events
    )
    reported_agent_names = {
        agent["name"]
        for event in progress_events
        for agent in (event.get("orchestration") or {}).get("activeAgents", [])
    }
    assert {
        "Requirement Processing Agent",
        "Destination Discovery Agent",
        "Meals Recommendation Agent",
        "Selection & Clustering Agent",
        "Route & Schedule Agent",
        "Image Research Agent",
        "Validation & Cost Agent",
    } <= reported_agent_names
    assert any(
        name.startswith("Place Research Worker")
        for name in reported_agent_names
    )
    assert any(
        len((event.get("orchestration") or {}).get("activeWorkers", [])) >= 1
        for event in progress_events
    )
    assert {stage["stage"] for stage in result["agentTrace"]} >= {
        "destination_discovery",
        "attraction_recommendations",
        "meal_recommendations",
        "weather_and_opening_days",
    }
    assert result["orchestrationMeta"]["researchTasks"]["completedPlaces"] == 5


def test_generator_rejects_duplicate_attraction_names(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", None)

    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        if role == "discovery":
            return [{
                "name": "Repeated place",
                "category": "Heritage",
                "estimatedCostRange": {"lowInr": 0, "highInr": 100},
            } for _ in range(expected_count)]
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

    with pytest.raises(PlannerOutputError, match="fewer unique places"):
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
    assert response.json()["detail"] == "AI planner provider is temporarily unavailable."
    assert "GROQ_API_KEY" not in response.json()["detail"]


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


def test_place_research_has_enough_output_budget_for_nested_complete_results(monkeypatch):
    monkeypatch.setattr(planner, "GROQ_API_KEY", "test-key")
    observed = {}

    def handler(request):
        body = json.loads(request.content)
        observed["max_completion_tokens"] = body["max_completion_tokens"]
        return httpx.Response(200, json={
            "choices": [{
                "finish_reason": "stop",
                "message": {"content": json.dumps({"items": [{
                    "foods": [{"name": "Local breakfast"}, {"name": "Regional snack"}],
                    "photoSpots": [{"name": "River overlook"}],
                    "shoppingItems": [{"name": "Craft market"}],
                    "estimatedCostRange": {"lowInr": 100, "highInr": 250},
                }]})},
            }]
        })

    async def call_place_research():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await planner._call_agent(
                client,
                "place_research",
                "Research one place.",
                "{}",
                1,
                PlaceResearchPayload,
            )

    result = anyio.run(call_place_research)
    assert observed["max_completion_tokens"] == planner.PLACE_RESEARCH_OUTPUT_TOKEN_LIMIT
    assert len(result[0]["foods"]) == 2


@pytest.mark.parametrize(
    ("headers", "body", "expected"),
    [
        ({"retry-after": "2.5"}, {}, 2.5),
        ({"x-ratelimit-reset-tokens": "1m2.5s"}, {}, 62.5),
        ({}, {"error": {"message": "Rate limited. Please try again in 750ms."}}, 0.75),
    ],
)
def test_groq_retry_delay_uses_provider_retry_window(headers, body, expected):
    response = httpx.Response(429, headers=headers, json=body)
    assert planner._retry_after_seconds(response) == pytest.approx(expected)



def _build_multi_agent_mock(monkeypatch, *, fail_place=None, duplicate_food_once=False, img_counter_start=0):
    monkeypatch.setattr(planner, "MAP_TOKEN", None)
    research_calls = {}
    img_counter = img_counter_start

    async def fake_image(client, name, destination, semaphore, *_args, **_kwargs):
        nonlocal img_counter
        img_counter += 1
        return ({
            "imageUrl": f"https://images.example.org/item-{img_counter}.jpg",
            "imageCredit": "Openverse · Tester · CC BY",
            "imageCreditUrl": f"https://openverse.org/item-{img_counter}",
        }, False)

    monkeypatch.setattr(planner, "resolve_image", fake_image)

    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        if role == "discovery":
            return [{
                "name": f"Place {index + 1}",
                "category": ["Heritage", "Nature", "Shopping", "Food", "Culture"][index % 5],
                "description": f"Authentic highlight {index + 1}.",
                "bestTimeOfDay": ["morning", "afternoon", "evening"][index % 3],
                "durationMins": 60,
                "nearbyArea": f"District {index + 1}",
                "openingHoursHint": "Verify locally",
                "tips": "Check current schedule.",
                "estimatedCostRange": {"lowInr": 100, "highInr": 250},
            } for index in range(expected_count)]

        if role == "meals":
            data = json.loads(request_data)
            days = data["days"]
            periods = ["breakfast", "lunch", "dinner"]
            out = []
            for d in range(1, days + 1):
                for p in periods:
                    out.append({
                        "dayNumber": d,
                        "mealPeriod": p,
                        "name": f"Day {d} {p.title()} Kitchen",
                        "description": "Local meal option.",
                        "locationName": f"Quarter {d}",
                        "estimatedCostRange": {"lowInr": 150, "highInr": 350},
                    })
            return out

        if role == "place_research":
            payload = json.loads(request_data)
            p_name = payload["placeName"]
            research_calls[p_name] = research_calls.get(p_name, 0) + 1
            call_num = research_calls[p_name]
            excluded = set(payload.get("excludeAlreadyRecommendedNames") or [])

            if fail_place and p_name == fail_place:
                raise PlannerOutputError(f"Simulated worker timeout on {p_name}")

            food_name = f"{p_name} Signature Dish"
            if duplicate_food_once and call_num == 1:
                food_name = "Shared Duplicate Curry"
            if excluded and ("Shared Duplicate Curry" in excluded or food_name in excluded):
                food_name = f"{p_name} Replaced Dish {call_num}"

            return [{
                "detailedDescription": f"Verified guide for {p_name}.",
                "address": f"Main Rd, {p_name}",
                "openingHours": "Verify hours locally",
                "facilities": ["Restrooms", "Water"],
                "nearbyAttractions": ["Neighboring Landmark"],
                "whyForYou": "Matches trip interests cleanly.",
                "whatToCarry": ["Water"],
                "tips": "Arrive early.",
                "foods": [
                    {"name": food_name, "description": "Local delicacy", "locationName": p_name},
                    {"name": f"{p_name} Dessert", "description": "Sweet treat", "locationName": p_name},
                ],
                "photoSpots": [{"name": f"{p_name} Terrace View", "description": "Panoramic angle", "locationName": p_name}],
                "shoppingItems": [{"name": f"{p_name} Craft Shop", "description": "Artisan keepsake", "locationName": p_name}],
                "activities": [{"name": f"{p_name} Heritage Walk", "description": "Guided tour", "locationName": p_name}],
                "extraCategories": [{"title": "Local customs", "items": [{"name": f"{p_name} Dress Etiquette", "description": "Modest attire recommended", "locationName": p_name}]}],
                "estimatedCostRange": {"lowInr": 120, "highInr": 260},
            }]
        raise AssertionError(f"Unexpected role {role}")

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    return research_calls


@pytest.mark.parametrize("days", [1, 3, 7])
def test_1_different_trip_durations_with_dates(monkeypatch, days):
    _build_multi_agent_mock(monkeypatch)
    req = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": days,
        "startDate": "2026-06-01",
    })
    result = anyio.run(planner.generate_itinerary, req)
    assert len(result["dayPlans"]) == days
    assert result["dayPlans"][0]["dateLabel"] == "2026-06-01"
    if days > 1:
        assert result["dayPlans"][-1]["dateLabel"] == f"2026-06-0{days}"


@pytest.mark.parametrize("pace", ["relaxed", "balanced", "packed"])
def test_2_different_exploration_paces(monkeypatch, pace):
    _build_multi_agent_mock(monkeypatch)
    req = main.PlanRequest.model_validate({**VALID_REQUEST, "days": 2, "hoursPerDay": 8, "pace": pace})
    result = anyio.run(planner.generate_itinerary, req)
    assert result["pace"] == pace
    assert result["orchestrationMeta"]["researchTasks"]["totalPlaces"] > 0


@pytest.mark.parametrize(
    ("mode_fields", "expected_total"),
    [
        ({"countMode": "auto"}, 4),
        ({"countMode": "per_day", "placesPerDay": 3}, 6),
        ({"countMode": "total", "totalPlaces": 5}, 5),
        # Fixed mode conflict exceeds hoursPerDay/1.5 without silently hiding stops
        ({"countMode": "per_day", "placesPerDay": 6}, 12),
    ],
)
def test_3_selection_modes_and_conflict_flagging(monkeypatch, mode_fields, expected_total):
    _build_multi_agent_mock(monkeypatch)
    req = main.PlanRequest.model_validate({**VALID_REQUEST, "days": 2, "hoursPerDay": 4, **mode_fields})
    result = anyio.run(planner.generate_itinerary, req)
    all_stops = [s for d in result["dayPlans"] for s in d["stops"]]
    assert len(all_stops) == expected_total
    if mode_fields.get("placesPerDay") == 6:
        assert result["itineraryCheck"]["optionalStopCount"] > 0
        assert result["itineraryCheck"]["status"] == "warnings"


@pytest.mark.parametrize("travel_mode", ["driving", "transit", "walking"])
def test_4_different_transportation_modes(monkeypatch, travel_mode):
    _build_multi_agent_mock(monkeypatch)
    req = main.PlanRequest.model_validate({**VALID_REQUEST, "days": 1, "travelMode": travel_mode})
    result = anyio.run(planner.generate_itinerary, req)
    assert result["travelMode"] == travel_mode
    assert f"travelmode={travel_mode}" in result["dayPlans"][0]["stops"][0]["directionsUrl"]


@pytest.mark.parametrize("total_places", [5, 10, 15])
def test_5_dynamic_workers_research_every_selected_place(monkeypatch, total_places):
    research_calls = _build_multi_agent_mock(monkeypatch)
    days = 3 if total_places <= 10 else 5
    req = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": days,
        "hoursPerDay": 10,
        "countMode": "total",
        "totalPlaces": total_places,
    })
    result = anyio.run(planner.generate_itinerary, req)
    all_stops = [s for d in result["dayPlans"] for s in d["stops"]]
    assert len(all_stops) == total_places
    assert len(research_calls) == total_places
    assert result["orchestrationMeta"]["researchTasks"]["completedPlaces"] == total_places
    assert len({s["researchTaskId"] for s in all_stops}) == total_places


def test_6_and_9_duplicate_detection_triggers_backward_and_forward_correction(monkeypatch):
    research_calls = _build_multi_agent_mock(monkeypatch, duplicate_food_once=True)
    req = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 1,
        "hoursPerDay": 6,
        "countMode": "total",
        "totalPlaces": 2,
    })
    progress_events = []

    async def capture_progress(event):
        progress_events.append(event)

    result = anyio.run(planner.generate_itinerary, req, capture_progress)
    assert result["orchestrationMeta"]["backtrackCount"] >= 1
    assert result["orchestrationMeta"]["duplicateCorrections"] >= 1
    # Affected place was sent back to research while sibling stop completed in 1 pass
    assert sorted(research_calls.values()) == [1, 2]
    all_foods = [
        f["name"]
        for d in result["dayPlans"]
        for s in d["stops"]
        for f in s["foods"]
    ]
    assert len(all_foods) == len(set(all_foods))
    research_stage_events = [
        event for event in progress_events
        if event["stage"] == "place_meal_recommendations"
    ]
    assert research_stage_events[-1]["status"] == "completed"
    assert research_stage_events[-1]["progressPercent"] == 92


def test_7_image_research_openverse_wikipedia_uniqueness_and_accessibility():
    from app.media import resolve_image, verify_image_accessible

    async def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if "api.openverse.org" in url:
            return httpx.Response(200, json={
                "results": [
                    {"title": "Icon SVG", "thumbnail": "https://cdn.example.org/badge.svg"},
                    {"title": "Signature dish 1", "thumbnail": "https://cdn.example.org/dish-1.jpg", "creator": "Chef", "license": "cc0", "tags": [{"name": "dish"}]},
                    {"title": "Signature dish 2", "thumbnail": "https://cdn.example.org/dish-2.jpg", "creator": "Chef", "license": "cc0", "tags": [{"name": "dish"}]},
                ]
            })
        if request.method == "HEAD":
            if "broken" in url:
                return httpx.Response(404)
            return httpx.Response(200, headers={"content-type": "image/jpeg"})
        return httpx.Response(200, json={})

    async def run():
        reserved = set()
        sem = asyncio.Semaphore(4)
        lock = asyncio.Lock()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            img1, ph1 = await resolve_image(c, "Signature dish", "Tokyo", sem, reserved, lock, item_kind="food")
            img2, ph2 = await resolve_image(c, "Signature dish", "Tokyo", sem, reserved, lock, item_kind="food")
            ok = await verify_image_accessible(c, img1["imageUrl"])
            bad = await verify_image_accessible(c, "https://cdn.example.org/broken.jpg")
            return img1, ph1, img2, ph2, ok, bad

    img1, ph1, img2, ph2, ok, bad = anyio.run(run)
    assert ph1 is False and ph2 is False
    assert img1["imageUrl"] != img2["imageUrl"]
    assert ok is True and bad is False


def test_8_worker_failure_prevents_partial_plan_success(monkeypatch):
    research_calls = _build_multi_agent_mock(monkeypatch, fail_place="Place 1")
    req = main.PlanRequest.model_validate({
        **VALID_REQUEST,
        "days": 1,
        "hoursPerDay": 8,
        "countMode": "total",
        "totalPlaces": 3,
    })
    with pytest.raises(PlannerOutputError, match="Place research did not complete for every selected stop: Place 1"):
        anyio.run(planner.generate_itinerary, req)
    assert research_calls["Place 1"] == 5


def test_10_incomplete_research_category_reprocesses_only_affected_task(monkeypatch):
    monkeypatch.setattr(planner, "MAP_TOKEN", None)
    calls = {"Place 1": 0, "Place 2": 0}

    async def fake_image(*_a, **_kw):
        return ({"imageUrl": "https://cdn.example.org/unique.jpg", "imageCredit": "Openverse", "imageCreditUrl": "https://openverse.org"}, False)

    monkeypatch.setattr(planner, "resolve_image", fake_image)

    async def fake_agent(client, role, instructions, request_data, expected_count, item_type):
        if role == "discovery":
            return [{"name": f"Place {i}", "category": "Heritage", "estimatedCostRange": {"lowInr": 0, "highInr": 100}} for i in range(1, expected_count + 1)]
        if role == "meals":
            return [{"dayNumber": 1, "mealPeriod": p, "name": f"Meal {p}", "estimatedCostRange": {"lowInr": 50, "highInr": 100}} for p in ["breakfast", "lunch", "dinner"]]
        p_name = json.loads(request_data)["placeName"]
        calls[p_name] += 1
        # Simulate Place 1 succeeding on first pass; Place 2 returning incomplete/empty category initially
        if p_name == "Place 2" and calls[p_name] == 1:
            return [{"detailedDescription": "Incomplete", "foods": [{"name": "A"}, {"name": "B"}], "photoSpots": [], "shoppingItems": [{"name": "Shop"}], "estimatedCostRange": {"lowInr": 0, "highInr": 100}}]
        return [{
            "detailedDescription": "Complete",
            "foods": [{"name": f"{p_name} Dish 1"}, {"name": f"{p_name} Dish 2"}],
            "photoSpots": [{"name": f"{p_name} View"}],
            "shoppingItems": [{"name": f"{p_name} Craft"}],
            "activities": [{"name": f"{p_name} Walk"}],
            "estimatedCostRange": {"lowInr": 0, "highInr": 100},
        }]

    monkeypatch.setattr(planner, "_call_agent", fake_agent)
    req = main.PlanRequest.model_validate({**VALID_REQUEST, "days": 1, "hoursPerDay": 6, "countMode": "total", "totalPlaces": 2})
    result = anyio.run(planner.generate_itinerary, req)
    assert calls["Place 1"] == 1
    assert calls["Place 2"] >= 2
    assert result["orchestrationMeta"]["researchTasks"]["completedPlaces"] == 2



def test_plan_request_rejects_overflow_start_date_and_empty_interest(monkeypatch):
    monkeypatch.setattr(main, "PLANNER_SERVICE_SECRET", "test-secret")

    overflow = anyio.run(
        post_plan,
        {"X-Service-Secret": "test-secret"},
        {**VALID_REQUEST, "startDate": "9999-12-28", "days": 7},
    )
    assert overflow.status_code == 422

    empty_interest = anyio.run(
        post_plan,
        {"X-Service-Secret": "test-secret"},
        {**VALID_REQUEST, "interests": [""]},
    )
    assert empty_interest.status_code == 422
