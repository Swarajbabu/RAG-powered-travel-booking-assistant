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

The planner asks Gemini for attractions and their place-specific food, photo,
and shopping suggestions in one response. Wikimedia Commons image search adds
attributable photos when available. It performs at most 24 image searches per
itinerary; missing and over-limit images use a local placeholder and are
reported in warnings. Mapbox geocoding adds coordinates when available and
Mapbox Directions estimates driving or walking routes when all stops on a day
have coordinates. Transit routes and routes with missing coordinates may be
unavailable. The planner does not independently verify venue details, opening
hours, or prices. It estimates attraction visit durations, schedules stops
within daily hours, adds a 20-minute between-stop planning allowance, marks
overflow stops optional, and calculates daily workload and average visit time.
The allowance is not a travel-time estimate.
Attraction and meal suggestions are generated in parallel. Each day includes
one breakfast, lunch, and dinner suggestion; these are recommendations, not
verified opening-hour-aware meal appointments. Per-person daily INR ranges
sum AI-estimated attraction-entry and meal costs; they exclude transport and
lodging and are not quotes or verified prices. The response includes
`itineraryCheck` counts and daily-window status, and an `agentTrace` of actual
completed or unavailable provider stages. Weather and verified opening-day
checks report as unavailable unless a provider is configured.
The service requires `GEMINI_API_KEY` and `PLANNER_SERVICE_SECRET`; `MAP_TOKEN`
is optional. It returns 503 when Gemini is unavailable or not configured and
502 when Gemini returns unusable output; it does not fabricate replacement
recommendations.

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
  "foodPreference": "vegetarian",
  "startingArea": "Assi Ghat",
  "dailyStartTime": "09:00",
  "pace": "auto",
  "travelMode": "walking",
  "startDate": null,
  "dailyBudget": null
}
```

`countMode` may be `auto`, `per_day`, or `total`; include `placesPerDay` only
for `per_day` and `totalPlaces` only for `total`. The itinerary supports 1-7
days, 3-14 exploration hours per day, and a daily window that does not pass
midnight. A fixed per-day count is 2–8 places; a trip-wide total is limited to
8 per day. Interests may be empty. `foodPreference`, `startingArea`, `startDate`,
and `dailyBudget` are optional. `pace` defaults to `auto`; in Auto mode the
planner classifies the schedule as relaxed, balanced, or packed from its
busiest day's planned-time percentage. Manual relaxed, balanced, or packed
selections are also accepted.

The browser-facing `POST /itineraries/generate` route creates an owner-scoped
generation job and redirects to `/itineraries/generation/:jobId`. The progress
page reads authenticated job snapshots from
`GET /itineraries/generation/:jobId/status` and server-sent events from
`GET /itineraries/generation/:jobId/events`. A status response is not visible
to users other than the job owner.

For live planner-stage updates, configure
`PLANNER_PROGRESS_CALLBACK_URL` in the core app to a URL the planner service
can reach, such as `http://localhost:8080/internal/itinerary-progress` for a
single local process. The planner forwards real stage updates to that internal
route using `X-Service-Secret`; the route validates the secret and CSRF is
exempted only for this authenticated callback. If callbacks are not configured
or streaming is unavailable, the page polls the job status and reconciles the
planner's final trace.

Response: [plan.response.json](../shared/contracts/plan.response.json). It
contains every day and its stops. Each stop includes its own food, photo, and
local-favorite recommendations with location names, image URLs and credits, and
Google Maps directions links. Stop and recommendation coordinates are
optional; directions links use coordinates when available and fall back to
searching by name and destination. Each day includes visit time, the
between-stop allowance, planned versus available time, average visit duration,
workload percentage, calculated pace, meal recommendations, and a per-person
AI-generated cost range. Stops that do not fit within the daily time window
are marked optional. Generated recommendations, cost ranges, and durations
are labeled as estimates.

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
