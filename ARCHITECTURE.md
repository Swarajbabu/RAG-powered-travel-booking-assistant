# Wanderlust Microservices Architecture

## Services

| Service | Language | Owns | Status |
|---|---|---|---|
| `core-app` | Node / Express / EJS | Users, listings, bookings, payments, room sharing, car pools, saved itineraries | Existing app |
| `rag-service` | Python / FastAPI | PDF ingestion, vector search, chatbot answers (`rag_documents`) | Existing app |
| `ai-planner-service` | Python / FastAPI | Multi-agent itinerary suggestions | Implemented |

The browser communicates only with `core-app`. The Python services are internal:

```text
Browser --> core-app --> rag-service         (chat)
                   \---> ai-planner-service  (itinerary)
core-app --> MongoDB Atlas
rag-service --> MongoDB Atlas (rag_documents + vector index only)
```

## Repository layout

```text
services/
  core-app/
  rag-service/
  ai-planner-service/
    README.md
shared/
  contracts/
docs/
  api-contracts.md
```

The service boundaries share JSON contracts only; they do not share code.

The core app includes car-pool trip posting, filtering, seat requests and
approval, member chat, and mutually consented contact sharing.

## Service rules

1. Only `core-app` is reachable from the browser.
2. `core-app` sends `X-Service-Secret` on every internal service request.
   The Python services return 401 when the configured secret is absent or invalid.
3. `core-app` owns user, booking, room-share, car-pool, and itinerary data.
   `rag-service` owns only `rag_documents`; the planner persists nothing.
4. Internal requests have timeouts (about 10 seconds for RAG, 60 seconds for
   planning). A Python service outage must not block other core-app functions.
5. Each Python service exposes `GET /health`.

## Internal contracts

The request/response JSON schemas and endpoint details are maintained in
[docs/api-contracts.md](docs/api-contracts.md). The RAG service provides
authenticated `POST /chat`, admin-only PDF ingestion, and `/health`. The
planner provides authenticated `POST /plan` and `/health`, and currently
generates synchronous AI suggestions. Venue facts, opening hours, route times,
and place photos are not independently verified.

## Deployment

Deployment infrastructure is intentionally out of scope. Do not add Docker,
Compose, Kubernetes, Terraform, or CI configuration as part of this layout.
