# AI Planner Service

This service is reserved for the future multi-agent itinerary generator. It will
accept authenticated internal requests from `core-app` and return itinerary
JSON that `core-app` validates and saves.

The service is intentionally not implemented yet. Until then, `core-app`
returns HTTP 501 with `Planner coming soon`.

See [the internal API contracts](../../docs/api-contracts.md) for the planned
`POST /plan` request and response.
