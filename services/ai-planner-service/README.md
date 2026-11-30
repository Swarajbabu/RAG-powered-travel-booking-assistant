# AI Planner Service

This internal FastAPI service generates day-by-day trip suggestions with
parallel Gemini specialists for attractions, food, shopping, and
photography/adventure. `core-app` calls authenticated `POST /plan`, validates
the result through its Mongoose model, and owns itinerary persistence.

## Configuration

The service reads `PLANNER_SERVICE_SECRET`, `GEMINI_API_KEY`, and optionally
`PLANNER_GEMINI_MODEL` and `MAP_TOKEN` from this service's `.env` or the
repository root `.env`. Use the same `PLANNER_SERVICE_SECRET` in `core-app`.
Without `MAP_TOKEN`, the plan still generates but map coordinates are omitted.

Gemini supplies suggestions, not verified listings. The current service does
not verify venue details, opening hours, or prices, and does not provide place
photos. In Auto pace mode, attraction visit durations are AI estimates. The
planner schedules stops within the supplied daily hours, includes a
20-minute between-stop planning allowance (not a route-time estimate), marks
overflow recommendations optional, and reports daily workload and average
visit time. When all daily stops have coordinates, Mapbox Directions is used
for driving or walking route estimates. Transit and unavailable routes fall
back to the planning allowance, which is identified in the response warnings.

## Run locally

```powershell
python -m pip install -r requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8002
```

Run the service tests from this directory with `python -m pytest`.

See [the internal API contracts](../../docs/api-contracts.md) for the
`POST /plan` request and response.
