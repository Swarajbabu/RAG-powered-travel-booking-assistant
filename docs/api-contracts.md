# Internal API Contracts

Only `core-app` is exposed to the browser. It calls the Python services over
internal HTTP and includes `X-Service-Secret` on every internal request. Each
Python service must return HTTP 401 when that shared secret is absent or
invalid.

## RAG service

### `POST /chat`

Request: [chat.request.json](../shared/contracts/chat.request.json)

```json
{
  "question": "Best time to visit Hyderabad?",
  "sessionId": "abc123"
}
```

Response: [chat.response.json](../shared/contracts/chat.response.json)

```json
{
  "answer": "...",
  "sources": [{ "title": "Hyderabad guide", "page": 4 }]
}
```

The existing chat UI may also send the optional `history`, `pageContext`, and
`language` fields defined in the request schema. The service owns only the
MongoDB `rag_documents` collection and its Atlas vector index.

### `POST /ingest`

Admin-only PDF ingestion endpoint. It accepts a PDF upload and indexes its
contents in `rag_documents` (PDFs up to 25 MB). The internal service secret is
required; this endpoint is not exposed through `core-app`.

### `GET /health`

Returns `{ "status": "ok" }`.

## AI planner service

The planner service generates itinerary suggestions with parallel Gemini
specialists for attractions, food, shopping, and photography/adventure.
Mapbox geocoding adds map coordinates and Mapbox Directions estimates driving
or walking routes when all stops on a day have coordinates. Transit routes and
routes with missing coordinates may be unavailable. The planner does not
currently verify venue details, opening hours, prices, or provide place images.
It estimates attraction visit durations, schedules stops within daily hours,
adds a 20-minute between-stop planning allowance, marks overflow stops optional,
and calculates daily workload and average visit time. The allowance is not a
travel-time estimate.
The service requires `GEMINI_API_KEY` and `PLANNER_SERVICE_SECRET`; `MAP_TOKEN`
is optional. It returns 503 when Gemini is unavailable or not configured and
502 when an agent returns unusable output. It does not substitute fabricated
fallback data.

### `POST /plan`

Request: [plan.request.json](../shared/contracts/plan.request.json)

```json
{
  "destination": "Hyderabad",
  "days": 3,
  "hoursPerDay": 8,
  "countMode": "per_day",
  "placesPerDay": 5,
  "interests": ["food", "photography", "shopping", "adventure"],
  "dailyStartTime": "09:00",
  "pace": "auto",
  "travelMode": "walking",
  "startDate": null,
  "dailyBudget": null
}
```

`countMode` may be `auto`, `per_day`, or `total`; include `placesPerDay` only
for `per_day` and `totalPlaces` only for `total`. `startDate` and `dailyBudget`
are optional. `pace` defaults to `auto`; in Auto mode the planner classifies the
schedule as relaxed, balanced, or packed from its busiest day's planned-time
percentage. Manual relaxed, balanced, or packed selections are also accepted.

Response: [plan.response.json](../shared/contracts/plan.response.json). It
contains day plans with stops, food and shopping ideas, and photo opportunities.
Each day includes visit time, the between-stop allowance, planned versus
available time, average visit duration, workload percentage, and calculated
pace. Stops that do not fit within the daily time window are marked optional.
Generated recommendations and durations are labeled as estimates. Coordinates
and route distance/time estimates are optional, and the current version does
not return venue photos.

### `GET /health`

Returns `{ "status": "ok" }`.

## Ownership and failure behavior

- `core-app` owns users, listings, bookings, payments, room shares, car pools,
  and saved itineraries.
- `rag-service` owns only `rag_documents`.
- `ai-planner-service` stores no itinerary data; `core-app` validates and saves
  plans in MongoDB.
- Internal calls use bounded timeouts. RAG failures show a friendly chat error
  and do not prevent browsing, booking, or room sharing.
