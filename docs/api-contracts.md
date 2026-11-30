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

The planner is not implemented yet. `core-app` currently returns HTTP 501 with
`Planner coming soon`.

### `POST /plan`

Request: [plan.request.json](../shared/contracts/plan.request.json)

```json
{
  "destination": "Hyderabad",
  "days": 3,
  "hoursPerDay": 8,
  "placesPerDay": 5,
  "interests": ["food", "photography", "shopping", "adventure"]
}
```

Response: [plan.response.json](../shared/contracts/plan.response.json). A stop
may include directions, nearby food and shopping, photo spots, and image URLs.
The eventual asynchronous interface may return `{ "jobId": "..." }` initially,
with `GET /plan/{jobId}` providing job status and its result.

### `GET /health`

Returns `{ "status": "ok" }`.

## Ownership and failure behavior

- `core-app` owns users, listings, bookings, payments, room shares, car pools,
  and saved itineraries.
- `rag-service` owns only `rag_documents`.
- `ai-planner-service` stores no itinerary data; `core-app` will persist plans.
- Internal calls use bounded timeouts. RAG failures show a friendly chat error
  and do not prevent browsing, booking, or room sharing.
