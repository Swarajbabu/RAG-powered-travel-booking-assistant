# AI Personalized Itinerary Planner

This document explains the complete product design, existing implementation,
agent workflow, data flow, image handling, UI behavior, API, validation,
testing, and planned build phases for Wanderlust's AI itinerary feature.

The project is an existing server-rendered Express/EJS application. React,
Tailwind, a separate UI framework, or a rewrite of the booking and RAG
application are not required.

### Current implementation status

The first end-to-end slice is implemented: one Gemini response proposes
attractions and place-specific food, photo, and shopping ideas; the planner
enriches them with Wikimedia Commons images when available, local placeholder
fallbacks, location names, and Google Maps directions. Saved plans now render
every day on the same EJS page with recommendation cards beneath each place.
Generation now runs as an owner-scoped MongoDB job and shows planner-stage
updates on an EJS progress page through authenticated server-sent events, with
an authenticated polling fallback. FastAPI reports real stage boundaries to
Express only when `PLANNER_PROGRESS_CALLBACK_URL` is configured; without it,
the page still polls and reconciles stages from the completed planner trace.
The results page lists every generated day, displays per-day and trip cost
ranges, meal recommendations, itinerary-check counts and warnings, labels
unavailable weather/opening checks, and offers a print-friendly view. A
separate owner-scoped place page shows each stop's food, photo, and shopping
recommendations. Travelers can replace a scheduled stop with an optional stop
from that same day; other days stay unchanged, while route, travel-time, and
cost estimates for the edited day are cleared because they are not recalculated.
Verified venue and cost data, time-booked meals, weather, and the remaining
phases below are still planned work; estimates are never presented as verified
facts.

## 1. What the Feature Does

A signed-in traveler enters a destination and trip preferences. The system
returns a complete day-by-day itinerary with:

- Exact time slots for each stop
- Estimated visit durations
- Travel time and distance between stops
- Lunch and, when applicable, dinner
- Places to carry
- Local tips and etiquette
- Nearby foods
- Photo spots
- Images and source credits
- Google Maps directions for each item
- A full-day Google Maps route
- Estimated daily cost
- Weather, date, opening-day, and budget warnings
- Agent progress and trace information
- Saved itineraries owned by the current user

The system must always distinguish AI-generated suggestions from verified
facts. It does not claim that an attraction is open, a price is current, or a
venue detail is confirmed.

## 2. Technology and Existing Architecture

```mermaid
flowchart LR
    Browser["Traveler browser"] --> Core["Express core-app / EJS"]
    Core --> Mongo[("MongoDB Atlas")]
    Core -->|"POST /plan<br/>X-Service-Secret"| Planner["Python FastAPI planner"]
    Planner --> Gemini["Google Gemini API"]
    Planner --> Mapbox["Mapbox geocoding and directions"]
    Planner --> Images["Image providers"]
    Core -->|"POST /chat"| RAG["Existing RAG service"]
    RAG --> AtlasVector[("Atlas rag_documents")]
```

| Component | Responsibility |
|---|---|
| `services/core-app` | Authentication, CSRF, sessions, itinerary forms, MongoDB persistence, ownership checks, and EJS rendering |
| `services/ai-planner-service` | Pydantic request validation, recommendation generation, scheduling, route calculations, and image enrichment |
| `services/rag-service` | Existing private travel-document RAG service |
| MongoDB Atlas | Store users and saved itineraries |
| Gemini | Generate candidate descriptions and personalized recommendations |
| Mapbox | Geocode destinations and stops, calculate travel distance/time |
| Google Maps | Open item and complete-day directions in the browser |
| Wikimedia / Unsplash / Pexels | Resolve licensed or attributable fallback images |

The existing itinerary implementation uses this architecture. This first
implementation uses one Gemini request for the complete place-and-recommendation
batch to avoid a second generation round trip; the detailed traceable
multi-agent workflow described below remains a planned extension.

## 3. Request Form

The form is rendered by
`services/core-app/views/itineraries/new.ejs`.

### Required fields

| Field | UI control | Default | Rules |
|---|---|---|---|
| Destination City / Region | Text | Auto-filled when available | 2–150 characters |
| Trip Duration in Days | Number | 3 | 1–7 |
| Day Start Time | Time | 09:00 | Valid 24-hour time |
| Exploration Hours / Day | Number | 8 | 3–14 |
| Exploration Pace | Select | Auto | Auto, Relaxed, Moderate, Fast |
| Local Transport | Select | Cab / Car | Cab / Car, Bike / Scooter, Public Transport, Walking |
| How many places? | Select | Auto | Auto or fixed 2–8 per day |
| Interests | Checkboxes | Balanced mix | At least one; missing selection becomes a balanced mix |

### Optional fields

| Field | UI control | Default |
|---|---|---|
| Trip start date | Date | Empty |
| Daily budget per person | Number in INR | Empty |
| Hotel or starting area | Text | Empty |
| Food preference | Select | Any |
| Group type | Select | Solo |
| Must-visit places | Text or tag input | Empty |
| Places to avoid | Text or tag input | Empty |

The form shows this disclaimer below all controls:

> Recommendations and visit durations are AI estimates, not verified listings.
> Auto pace uses available hours, visit duration, route estimates when
> available, and a 20-minute between-stop allowance. Check local details and
> opening hours before visiting.

### UI validation

Inline messages should appear for:

- Missing or too-short destination
- Zero or out-of-range trip duration
- Hours below 3 or above 14
- Missing start time
- Fixed place count outside 2–8
- Start time plus daily hours passing midnight
- Fixed place count that cannot fit
- Missing interest selection

Missing interests are not a blocking error. The preference agent receives a
balanced mix of Nature, Culture, Heritage, Food, and Photography.

## 4. Example Input

For Varanasi:

```json
{
  "destination": "Varanasi, Uttar Pradesh",
  "days": 3,
  "start_time": "09:00",
  "hours_per_day": 8,
  "pace": "auto",
  "transport": "cab",
  "places_per_day": "auto",
  "start_date": "2026-12-20",
  "daily_budget_inr": 2400,
  "interests": ["heritage", "culture", "food", "photography"],
  "hotel_or_starting_area": "Godowlia",
  "food_preference": "veg",
  "group_type": "solo",
  "must_visit": ["Kashi Vishwanath Temple"],
  "avoid": []
}
```

The HTTP service currently uses the repository's internal field names:

```json
{
  "destination": "Varanasi, Uttar Pradesh",
  "days": 3,
  "hoursPerDay": 8,
  "countMode": "auto",
  "dailyStartTime": "09:00",
  "pace": "auto",
  "travelMode": "driving",
  "startDate": "2026-12-20",
  "dailyBudget": 2400,
  "interests": ["Heritage", "Culture", "Food", "Photography"]
}
```

The core-app converts EJS form fields into this internal shape. The browser
does not call the Python service directly.

## 5. Complete Agent Architecture

The feature uses one Pydantic shared state and single-purpose stateless
agents. FastAPI orchestrates the work; LangGraph is optional and should not be
added unless multiple retriable graph branches become difficult to maintain.

```mermaid
flowchart TD
    Form["EJS form"] --> Core["Express route"]
    Core --> Orchestrator["Orchestrator"]
    Orchestrator --> Preference["1. Preference Agent"]
    Preference --> Discovery["2. Discovery Agent"]
    Discovery --> Route["3. Route Agent"]
    Route --> Scheduler["4. Scheduler Agent"]
    Scheduler --> Enrich["5. Enrichment Agent"]
    Scheduler --> Budget["6. Budget / Weather Agent"]
    Enrich --> Validator["7. Validator Agent"]
    Budget --> Validator
    Validator -->|"valid"| Response["Structured itinerary"]
    Validator -->|"invalid day"| Retry["Re-plan only failed day"]
    Retry --> Validator
```

There are also eight logical stages from the product requirement. The
orchestrator is a separate stage and is responsible for retries and trace
metadata.

### Shared Pydantic state

```python
class ItineraryState(BaseModel):
    profile: Profile | None = None
    candidate_pool: list[CandidatePlace] = []
    used_places: set[str] = set()
    days: list[DayPlan] = []
    warnings: list[str] = []
    agent_trace: list[AgentTrace] = []
```

This state is not stored in MongoDB. MongoDB stores only the final saved
itinerary. `used_places` is normalized by place name and coordinates.

## 6. Individual Agent Responsibilities

### 8.1 Orchestrator

The orchestrator receives the form and controls execution:

1. Creates the shared state.
2. Runs Preference.
3. Runs Discovery.
4. Runs Route.
5. Runs Scheduler.
6. Runs Enrichment and Budget/Weather in parallel.
7. Runs Validator.
8. Re-runs only failed days, with a maximum of two retries.
9. Records duration, status, and summary for every agent.

Example trace:

```json
[
  {"agent": "Orchestrator", "status": "running", "summary": "Starting planner"},
  {"agent": "Preference", "status": "done", "summary": "Auto pace, cab, 480 minutes/day"},
  {"agent": "Discovery", "status": "done", "summary": "18 place candidates found"},
  {"agent": "Route", "status": "done", "summary": "3 geographic clusters"},
  {"agent": "Scheduler", "status": "done", "summary": "12 stops scheduled"},
  {"agent": "Enrichment", "status": "done", "summary": "Images and local tips added"},
  {"agent": "BudgetWeather", "status": "done", "summary": "Daily estimates calculated"},
  {"agent": "Validator", "status": "done", "summary": "All day plans passed"}
]
```

The final response includes the trace. SSE or short-polling can stream updates
while it runs.

### 8.2 Preference Agent

The preference agent converts the form into values such as:

```json
{
  "interest_weights": {
    "heritage": 0.30,
    "culture": 0.25,
    "food": 0.25,
    "photography": 0.20
  },
  "pace_factor": 1.0,
  "transport_speed": "cab",
  "available_minutes": 480
}
```

Pace behavior:

| Pace | Visit-duration multiplier |
|---|---|
| Relaxed | 1.25 |
| Moderate / Balanced | 1.00 |
| Fast / Packed | 0.80 |
| Auto | Uses estimated visit duration and available hours |

### 8.3 Discovery Agent

Discovery combines two sources:

1. Existing Atlas RAG knowledge about travel documents
2. Gemini structured recommendations

The candidate pool should contain approximately 2–3 times as many places as
the number required. Gemini may rank and describe candidates, but it does not
invent coordinates, opening hours, image URLs, or exact prices.

Each candidate has:

```json
{
  "name": "Kashi Vishwanath Temple",
  "category": "Heritage",
  "why_it_matches": "Matches Heritage and Culture interests",
  "estimated_visit_mins": 90,
  "best_time": "morning",
  "entry_fee_estimate": 0,
  "typical_opening_days": ["Monday", "Tuesday", "Wednesday"]
}
```

Entry fees and opening patterns are estimates or omitted. They must be labeled
as estimates when shown.

If RAG returns no useful results, Discovery continues with Gemini candidates
and adds a warning that document-grounded discovery was unavailable.

### 8.4 Route Agent

Route:

1. Groups candidates by geographic cluster.
2. Assigns one cluster theme per day.
3. Orders stops to reduce movement.
4. Applies sunrise, morning, afternoon, and sunset preferences.
5. Checks the `used_places` set before every assignment.
6. Keeps must-visit places when the request and schedule allow.

For Varanasi, an example cluster plan is:

| Day | Cluster | Stops |
|---|---|---|
| 1 | Old City and Ghats | Kashi Vishwanath, Dashashwamedh Ghat, Sarnath |
| 2 | Culture and Markets | Assi Ghat, Banaras Hindu University, Vishalakshi Ghat |
| 3 | Riverside Heritage | Ramnagar Fort, Tulsi Manas Temple, local food and shopping |

This clustering is a plan, not a guarantee that every real-world venue is
open or accessible.

### 8.5 Scheduler Agent

The scheduler performs real time arithmetic.

```text
available_minutes = hours_per_day * 60
lunch_minutes = 60
dinner_minutes = 45 if hours_per_day > 9, otherwise 0
per_stop_minutes = visit_minutes + travel_minutes + 20
```

The scheduler does not yet reserve meal time in the stop timeline. The
planner returns breakfast, lunch, and dinner suggestions as separate,
AI-generated recommendations; they are not time-booked meal appointments and
do not imply that a venue is open. Integrating meal durations into the daily
schedule remains a later enhancement.

Auto place count:

```text
floor((available_minutes - lunch_minutes - dinner_minutes)
      / average_per_stop_minutes)
```

Fixed place count:

```text
estimated_duration = sum(
    visit_minutes
    + travel_to_stop
    + 20-minute planning allowance
)
```

If the fixed count does not fit, the scheduler keeps a valid partial timeline
and adds:

> 5 places need about 9.5 hours; you have 8 hours.

It must never silently schedule the last stop after midnight.

The scheduler:

- Starts at the requested start time
- Adds route travel before stops
- Adds a 20-minute planning allowance between stops
- Adds lunch
- Marks overflowing stops optional
- Sets `optional` rather than deleting them

### 8.6 Enrichment Agent

Enrichment runs per stop and may run stops in parallel. It adds:

- `what_to_carry`
- Local tips and etiquette
- Nearby foods
- Nearby photo spots
- Place image and credit
- Directions URL
- Estimated cost
- Why the place was picked

Gemini may write descriptions and user-facing suggestions. Code—not Gemini—
constructs Google Maps links and coordinates.

### 8.7 Budget and Weather Agent

The agent estimates:

- Attraction entry fees
- Food cost
- Local transport cost
- Other daily expenses

The estimate is per person and includes a clearly visible AI-estimate label.
No exact price is presented as verified.

When a start date is supplied:

- Checks forecast data if a weather API is configured
- Checks requested weekday patterns
- Flags outdoor stops during bad weather
- Recommends indoor alternatives
- Does not mark weather or weekday facts as confirmed unless sourced

When no date is supplied:

> Check opening days and local conditions before visiting.

When no budget is supplied:

> Show daily cost estimate; it is informational and not a user budget limit.

### 8.8 Validator Agent

The validator blocks invalid plans with a named reason.

Validation rules:

- No normalized place name appears on two days
- No duplicate coordinates within tolerance
- The last stop plus lunch ends no later than the available window
- Fixed mode returns exactly the requested number or a documented warning
- Auto mode stays within one stop of the calculated count
- Lunch is present
- Day 1 starts at the requested start time
- Every item has an image and directions URL
- Every image URL is checked
- Daily cost is within budget or flagged
- Every stop belongs to the requested destination
- Optional overflow is explicitly marked
- Closed stops are not scheduled when a reliable weekday schedule is supplied

If one day fails, the orchestrator re-plans only that day. It never re-generates
the other days. After two retries, it returns the best valid result plus a
warning explaining the unresolved day.

## 7. Structured Data Model

Every place, food item, meal, and photo spot uses a common item shape.

```json
{
  "type": "place",
  "name": "Kashi Vishwanath Temple",
  "description": "One of Varanasi's most important temples.",
  "lat": 25.3109,
  "lng": 83.0107,
  "image_url": "https://...",
  "image_credit": "Source name",
  "directions_url": "https://www.google.com/maps/dir/?api=1&destination=25.3109,83.0107&travelmode=driving"
}
```

Every place stop contains:

```json
{
  "day": 1,
  "order": 1,
  "name": "Kashi Vishwanath Temple",
  "start_time": "09:00",
  "end_time": "10:30",
  "visit_minutes": 90,
  "travel_minutes_to_next": 20,
  "why_for_you": "Picked because you chose Heritage and Culture",
  "what_to_carry": ["Water", "Scarf", "Small cash"],
  "tips": ["Carry minimal valuables", "Follow temple photography rules"],
  "foods": [],
  "photo_spots": [],
  "shopping_items": [],
  "estimated_cost_inr": 100
}
```

### Required nested recommendations for every place

Every expanded place card must show its own related recommendations, not just
one food/photo/shopping list elsewhere on the itinerary:

- **Food nearby:** 2–3 local dishes or food places. Each entry has its own
  image, image credit, location, and directions link.
- **Photo ideas:** 1–3 nearby photo spots or suggested shots. Each entry has
  its own image, image credit, location, and directions link.
- **Shopping / local favorites:** relevant local products, crafts, or
  souvenirs. Each entry has its own representative image, image credit, the
  market/shop location (or a destination search location if an exact shop is
  unknown), and directions link.

The user’s original brief explicitly requests the food and photo subitems
inside every place stop. It requests shopping recommendations as a separate
agent output; making shopping items a per-place subpart is an additional
clarification in this specification.

Use the common item shape for each nested entry:

```json
{
  "type": "food",
  "name": "Kachori",
  "description": "A local food suggestion; specific venue details are unverified.",
  "lat": 25.31,
  "lng": 83.01,
  "location_name": "Godowlia market area, Varanasi",
  "image_url": "https://...",
  "image_credit": "Image provider / creator",
  "directions_url": "https://www.google.com/maps/dir/?api=1&destination=25.31,83.01&travelmode=driving"
}
```

For food, photo, and shopping subitems, directions must lead to the item's
location, not merely back to the main attraction. If precise coordinates or
a verified shop are unavailable, build a Google Maps search URL from the
URL-encoded item name and destination. Label product images as representative
and never imply that an item is currently in stock.

Every day contains:

```json
{
  "day_number": 1,
  "cluster_name": "Old City and Ghats",
  "theme": "Heritage and sunrise routes",
  "stops": [],
  "meals": [],
  "total_cost_inr": 2400,
  "total_travel_km": 38,
  "warnings": []
}
```

The top-level response contains:

```json
{
  "itinerary_id": "optional after saving",
  "destination": "Varanasi, Uttar Pradesh",
  "days": [],
  "agent_trace": [],
  "warnings": [],
  "generated_content_notice": "AI-generated estimate"
}
```

The JSON contracts in `shared/contracts/plan.request.json` and
`shared/contracts/plan.response.json` should remain the API source of truth.

## 8. Image Workflow

Every place, food item, photo spot, and meal must have:

- `image_url`
- `image_credit`
- `directions_url`

### 8.1 Current implementation

```mermaid
flowchart TD
    Start["Need item image"] --> Limit{"Within 24 lookups?"}
    Limit -->|"yes"| Commons["Wikimedia Commons search"]
    Commons -->|"found"| Save["Store thumbnail and artist/license credit"]
    Commons -->|"no result or request error"| Placeholder["Use local placeholder"]
    Limit -->|"no"| Placeholder
```

The planner makes at most 24 Commons searches per itinerary and assigns the
local placeholder to remaining items so image lookups do not grow with the
maximum number of places. Search terms are built by code:

```text
<item name> <destination city>
```

Provider errors and missing images use the placeholder and are summarized in
the planner response warnings. EJS uses `loading="lazy"` on image cards. Adding
more providers and a browser `onError` handler remains future work.

### 8.2 Credits

The UI displays Commons source, artist, and license details when supplied by
the API. Other image providers are not enabled in the current implementation.

## 9. Directions Workflow

Directions URLs are always generated in code.

For coordinates:

```text
https://www.google.com/maps/dir/?api=1
&destination=<lat>,<lng>
&travelmode=<driving|walking|transit>
```

For missing coordinates:

```text
destination=<URL encoded place name, city, country>
```

The local transport form maps to:

| Form value | Google Maps travel mode |
|---|---|
| Cab / Car | driving |
| Bike / Scooter | driving |
| Public Transport | transit |
| Walking | walking |

### Full-day route

A day route link contains:

- One origin
- Destination stops
- Remaining stops as waypoints
- The selected transport mode

Example:

```text
https://www.google.com/maps/dir/?api=1
&origin=25.31889,83.01278
&waypoints=25.3109,83.0107|25.3005,83.0093
&destination=25.3005,83.0093
&travelmode=driving
```

The browser opens every directions link in a new tab with:

```html
target="_blank" rel="noreferrer"
```

## 10. Scheduling Example: Varanasi

Assume:

- Destination: Varanasi
- 3 days
- 09:00 start
- 8 exploration hours
- Cab / Car
- Heritage, Culture, Food, Photography
- Auto places
- INR 2400 daily budget

### Day 1 example

| Time | Stop or meal | Notes |
|---|---|---|
| 09:00–10:30 | Kashi Vishwanath Temple | Heritage, morning preference |
| 10:50–12:00 | Dashashwamedh Ghat | 20-minute allowance plus route travel |
| 12:00–13:00 | Lunch near Godowlia | Vegetarian local foods |
| 13:20–14:50 | Sarnath Museum | City-day route adjustment |
| 15:10–16:30 | Assi Ghat sunset walk | Photographic stop |

Example day output:

```text
Day 1: Old City and Ghats
Travel: 38 km estimated
Visit time: 320 minutes
Meals: 60 minutes
Transition allowance: 60 minutes
Estimated cost: INR 2,400
Warnings: verify temple entry and opening conditions
```

Exact recommendations are generated each run. They are not a hardcoded
destination template.

## 11. EJS User Interface

### 11.1 Form page

The form page is divided into logical sections:

```text
+--------------------------------------------------------+
| AI Personalized Trip Planner                           |
| [Saved Trips]                                           |
+--------------------------------------------------------+
| Destination                         Trip duration      |
| Start time                          Exploration hours  |
| Pace                                Local transport    |
| Place count                         Date / budget      |
| Interests checkboxes                                    |
| AI estimate disclaimer                                  |
| [ Generate Personalized Itinerary ]                     |
+--------------------------------------------------------+
```

Loading behavior:

```text
[ Generating itinerary... ]
[ spinner ] Discovering places
[ spinner ] Routing the days
[ spinner ] Scheduling stops
[ spinner ] Adding images and tips
```

The form button must disable only after browser validation succeeds. If
generation fails, restore the button and show a friendly inline or flash error.

### 11.2 Agent progress panel

During generation, show:

- Active agent name
- Completed agents
- Status: waiting, running, done, failed
- Short summary
- Elapsed time
- Failed-day retry result

This panel can be represented using Bootstrap cards and server events or
polling. It remains server-rendered EJS with JavaScript updates.

### 11.3 Results page

![All-days itinerary results mockup](./docs/itinerary-step-3-all-days.svg)

```text
+--------------------------------------------------------+
| Varanasi · 3-Day Itinerary                             |
| Cost | Travel | Pace | Budget | Start date             |
+-------------------------------+------------------------+
| Day 1 with all stops          | Map and route card     |
|                               |                        |
| 09:00  Place card             | Map markers            |
|        image | details        |                        |
|        directions             | [Open full-day route]  |
|                               |                        |
| 10:50  Place card             |                        |
| 12:00  Lunch slot             |                        |
+-------------------------------+------------------------+
| Day 2 with all stops                                    |
| Day 3 with all stops                                    |
+--------------------------------------------------------+
| Disclaimer and warnings                                |
+--------------------------------------------------------+
```

Render every day in `dayPlans` and every stop in each day's `stops` array.
Do not truncate the list, hide days behind tabs, or silently omit optional
stops. Mark optional stops clearly. All day sections should be expanded by
default so the full trip is visible at first load.

Completeness and factual accuracy are separate requirements:

- **Completeness:** preserve the service response order and render every
  returned day, stop, meal, and nested recommendation. Do not use `.slice()`,
  "show first N" limits, or filters that silently drop items.
- **Factual accuracy:** use provider-backed coordinates and image credits when
  available. Label AI-generated estimates and unknown details; do not invent
  opening hours, prices, coordinates, stock, or verification.
- **Visible validation:** compare the rendered stop count with the validated
  response count in tests. If an item has incomplete data, show it with an
  unavailable-data label instead of silently removing it.

The EJS view should iterate the complete response:

```ejs
<% itinerary.dayPlans.forEach(function(day) { %>
  <% day.stops.forEach(function(stop) { %>
    <%- include("partials/_item-card", { item: stop, type: "place", day }) %>
  <% }); %>
<% }); %>
```

On mobile:

- Day sections stack vertically and remain visible
- Each day's timeline remains single-column
- The day's map appears within or below its section
- Item cards use full width
- Directions buttons remain keyboard accessible
- Image cards do not cause horizontal overflow

The separate place-details page stacks its image and summary below the large
breakpoint, lets recommendation groups wrap to available width, and wraps the
same-day swap selector and button. It uses one page-level heading, labelled
navigation and forms, descriptive image alternatives, and safe external links.

### 11.4 Reusable item card

Create one EJS partial:

```text
views/itineraries/partials/_item-card.ejs
```

It should accept:

```ejs
<%- include("partials/_item-card", {
  item,
  type: "place",
  compact: false
}) %>
```

The card contains:

- Item type badge
- Lazy-loaded image
- Name and description
- Why-for-you text for places
- Carry/tips for places
- The place's own 2–3 food recommendations, each with its own image, location,
  and directions link
- The place's own 1–3 photo ideas/spots, each with its own image, location,
  and directions link
- The place's own local shopping/favorite-item suggestions, each with a
  representative image, market/shop location, and directions link
- Estimated cost
- Image credit
- Directions button

The same partial renders places, foods, meals, photo spots, and shopping
items. It must not depend on React.

### 11.5 Stop card

![Expanded place card with individual food, photo, and shopping recommendations](./docs/itinerary-place-details-mockup.svg)

```text
[09:00–10:30] [Place badge]
Kashi Vishwanath Temple

Why: Picked because you chose Heritage
Carry: Scarf, water, minimal cash
Tip: Follow current temple photography and entry guidance

[Food nearby — each tile has an image, location, and directions link]
- Kachori — image · Godowlia market · Get Directions
- Blue Lassi — image · Vishwanath Gali · Get Directions

[Photo ideas — each tile has an image, location, and directions link]
- Dashashwamedh Ghat — sample image · ghat location · Get Directions
- Temple-lane details — sample image · nearby lane · Get Directions

[Local favorites — each tile has a representative image and shop directions]
- Banarasi silk — representative image · local market area · Get Directions
- Wooden toys — representative image · local market area · Get Directions

[ Get Directions ] [ Swap this place ]
```

### 11.6 Every stop action

The stop card provides:

- `Swap this place`
- `Get Directions`
- Optional image expand

Swap calls the backend for only the selected day and place. It does not
regenerate or persist the other days in advance.

### 11.7 Printing

The print/PDF action should use a dedicated print stylesheet:

- Hide navigation
- Hide buttons
- Hide maps
- Show each day
- Show times and place names
- Show the AI-estimate disclaimer

The browser print dialog is sufficient in the first implementation. A hosted
PDF service is not needed unless the user explicitly requires downloaded PDFs.
The EJS results page uses this browser print dialog and hides navigation,
interactive maps, and route-launch controls while preserving every day,
recommendation, estimate, and visible itinerary check.

## 12. API Design

### Existing generation endpoint

```text
POST /itineraries/generate
```

This is the browser-facing EJS form endpoint. It validates the request,
creates an owner-scoped MongoDB generation job, and redirects to its EJS
progress page. The job calls the Python planner, saves the resulting itinerary,
and then redirects the browser to the saved itinerary page.

### Target internal endpoint

```text
POST /api/itinerary/generate
```

It accepts the JSON form body and supports:

- JSON response
- SSE agent trace
- Polling fallback
- Cache hit response
- Cache bypass

Example:

```json
{
  "destination": "Varanasi",
  "days": 3,
  "start_time": "09:00",
  "hours_per_day": 8,
  "pace": "auto",
  "transport": "cab",
  "places_per_day": "auto",
  "start_date": null,
  "daily_budget_inr": 2400,
  "interests": ["heritage", "culture", "food"]
}
```

### Owner-scoped place details and same-day stop swap

```text
GET  /itineraries/:id/days/:dayNumber/stops/:order
POST /itineraries/:id/days/:dayNumber/stops/:order/swap
```

The detail page loads the itinerary using both its id and the signed-in user id.
Its swap form accepts `swap[replacementOrder]`, which must identify an optional
stop on the same day. The server promotes that place into the selected scheduled
slot and moves the previous place into the optional slot. It rejects missing,
duplicate, cross-day, or out-of-window replacements without changing the saved
plan.

Only the selected day is rescheduled. Since no route provider is called during
the swap, its route distance, travel time, and cost range are cleared; its
schedule is recalculated from visit durations and the existing 20-minute
between-stop allowance, and the itinerary is marked for review. Users should
regenerate estimates before relying on the changed day.

### Progress endpoint

The browser-facing routes are authenticated and each job is scoped to its
creator:

```text
GET /itineraries/generation/:jobId
GET /itineraries/generation/:jobId/events
GET /itineraries/generation/:jobId/status
```

The events endpoint streams job snapshots as server-sent events. The status
endpoint returns the same snapshot as JSON for browsers and proxies that cannot
keep an event stream open. Both routes return not found for a job owned by
another user.

FastAPI progress callbacks are sent to the configured
`PLANNER_PROGRESS_CALLBACK_URL` with the same `X-Service-Secret` used for the
planner service boundary. The callback is accepted only at the internal
`POST /internal/itinerary-progress` route; it is excluded from browser CSRF
checks because the route authenticates the planner secret. Never expose that
secret or allow the callback URL to be supplied by a browser user.

The UI reports actual planner stage changes; it does not invent agent names,
completion percentages, or progress events. MongoDB stores job progress and
terminal state for one week. A job that remains queued or running past the
planner timeout plus a recovery window is marked interrupted when next viewed.

## 13. Caching

Cache key:

```text
destination
+ interests
+ pace
+ transport
+ days
+ hours per day
+ start date
+ place count mode
+ count
+ budget
+ locale / city
```

The cache stores only generated suggestions and never personal itinerary
ownership. It does not store user sessions or secrets.

Use an internal in-memory cache initially:

- TTL: 30–60 minutes
- Maximum entries: 500
- Stable key sorting
- One cache entry per normalized destination

MongoDB or Redis can replace it when shared instances or horizontal scaling
require it.

The UI provides:

```text
Refresh / bypass cache
```

If Gemini fails but cached output is fresh, the system may return cached output
with a warning.

## 14. Security and Validation

The following protections remain mandatory:

- Core-app login for saved itineraries
- EJS CSRF protection
- Itinerary route rate limiting
- `X-Service-Secret` on every Python service call
- Pydantic `extra="forbid"` request/response validation
- No browser access to the Python service
- API keys and secrets in environment variables
- MongoDB itinerary owner authorization
- Input limits on destination and optional text
- URL allowlists for image hosts
- Maximum upload and image sizes
- Escape all LLM text by EJS automatically

Do not log:

- API keys
- Secrets
- Full user session data
- Password-reset tokens

## 15. Failure Behavior

| Failure | Result |
|---|---|
| Gemini unavailable | HTTP 503, friendly core-app error |
| Invalid Gemini JSON | Retry or HTTP 502 |
| RAG has no context | Continue with Gemini and warning |
| Unknown destination | Friendly validation or 422 response |
| Mapbox unavailable | Keep plan and omit coordinates |
| Route unavailable | Use 20-minute planning allowance |
| Image provider unavailable | Continue fallback chain |
| All image providers fail | Local placeholder |
| One day invalid | Re-plan only that day |
| Two retries fail | Return best valid result and warning |
| Python timeout | 504 or partial plan when available |
| Swap failure | Keep original day and show inline error |

No result page should render an empty plan. If no meaningful stop can be
scheduled, show:

> We could not build a reliable route for this destination. Review the input
> and try again.

## 16. Environment Variables

Add or retain these variables:

```dotenv
# Existing
MONGODB_ATLAS=
SECRET=
MAP_TOKEN=
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash

# Planner service
PLANNER_SERVICE_URL=http://localhost:8002
PLANNER_SERVICE_SECRET=<same secret for core-app and planner>
PLANNER_REQUEST_TIMEOUT_MS=60000
PLANNER_GEMINI_MODEL=gemini-2.5-flash

# RAG discovery
RAG_SERVICE_URL=http://localhost:8001
RAG_SERVICE_SECRET=<same secret for core-app and RAG>

# Image providers
GOOGLE_PLACES_API_KEY=
UNSPLASH_ACCESS_KEY=
PEXELS_API_KEY=

# Optional weather
WEATHER_API_KEY=
WEATHER_PROVIDER=
```

Provider keys are optional for development. The system must always operate
with the local placeholder image fallback.

## 17. Local Commands

### Core app

```powershell
Set-Location services\core-app
npm ci
npm run dev
```

Open:

```text
http://localhost:8081
```

Existing form:

```text
http://localhost:8081/itineraries/new
```

### AI planner

```powershell
Set-Location .
.\services\ai-planner-service\.venv\Scripts\python -m uvicorn main:app `
  --app-dir services\ai-planner-service `
  --host 127.0.0.1 `
  --port 8002
```

Health check:

```text
http://localhost:8002/health
```

### RAG service

```powershell
Set-Location .
.\services\rag-service\.venv\Scripts\python -m uvicorn main:app `
  --app-dir services\rag-service `
  --host 127.0.0.1 `
  --port 8001
```

Health check:

```text
http://localhost:8001/health
```

## 18. Tests

### Python planner tests

```powershell
Set-Location services\ai-planner-service
..\..\services\ai-planner-service\.venv\Scripts\python -m pytest
```

Required test categories:

- Auto place count
- Fixed per-day count
- Fixed total-place count
- Relaxed, moderate, and fast scheduling
- Start-at-time behavior
- Midnight-overflow prevention
- Lunch and dinner slots
- Duplicate names and coordinates
- Fixed count outside the available hours
- Directions URL builder
- Coordinate fallback URL
- Google Maps travel-mode mapping
- Full-day route waypoints
- Image fallback order
- HTTP 404 image replacement
- Placeholder image guarantee
- Weather/weekday fallback
- Budget warning
- Invalid Pydantic output
- Mocked Gemini end-to-end Varanasi test
- Day-only retry
- RAG empty-result fallback

### Core app tests

```powershell
Set-Location services\core-app
npm.cmd test -- --runTestsByPath tests/itineraries.test.js
```

Required test categories:

- Form validation
- Planner request mapping
- Itinerary ownership
- Saved itinerary rendering
- Swap one day
- CSRF protection
- Rate limiting
- Missing planner service
- EJS directions output
- Escape output for LLM text

## 19. Files to Create or Modify

### Python service

```text
services/ai-planner-service/
├── app/
│   ├── agents/
│   │   ├── preference.py
│   │   ├── discovery.py
│   │   ├── route.py
│   │   ├── scheduler.py
│   │   ├── enrichment.py
│   │   ├── budget_weather.py
│   │   └── validator.py
│   ├── services/
│   │   ├── directions.py
│   │   ├── images.py
│   │   ├── geography.py
│   │   ├── weather.py
│   │   └── cache.py
│   ├── schemas.py
│   ├── state.py
│   ├── orchestrator.py
│   └── planner.py
├── main.py
└── tests/
```

### Express and EJS

```text
services/core-app/
├── routes/itinerary.js
├── controllers/itinerary.js
├── services/plannerClient.js
├── models/itinerary.js
├── middleware.js
├── public/js/itinerary-progress.js
├── public/css/itinerary.css
└── views/itineraries/
    ├── new.ejs
    ├── show.ejs
    └── partials/
        ├── _item-card.ejs
        ├── _day-timeline.ejs
        ├── _agent-progress.ejs
        └── _warnings.ejs
```

### Contracts and documentation

```text
shared/contracts/plan.request.json
shared/contracts/plan.response.json
docs/api-contracts.md
AI_ITINERARY_PLANNER.md
.env.example
```

## 20. Phased Build Order

| Phase | Deliverable | Verification |
|---|---|---|
| 1 | Repository analysis and approved implementation plan | No code changes |
| 2 | EJS planner layout, header, and step indicator | EJS rendering and responsive checks |
| 3 | Trip form, preferences, and request validation | Boundary and browser validation tests |
| 4 | Planner response data, cost estimates, and itinerary checks | Planner, contract, and persistence checks |
| 5 | Owner-scoped generation jobs, planner callbacks, and EJS progress UI | Ownership, stage callback, SSE, polling, and failure-path tests |
| 6 | Results review, print behavior, and visible itinerary checks | Implemented; focused EJS rendering and browser preview verified |
| 7 | Owner-checked place details and safe day-only swap | Implemented; focused swap and EJS tests pass |
| 8 | Responsive/accessibility acceptance and documentation | EJS semantic checks and browser checks at 390px/1440px plus print media pass; Mongo-backed route suite is blocked by Windows `spawn EFTYPE` |

Each phase ends with:

- Changed files
- Run and test commands
- Assumptions
- Open decisions
- A summary for approval before the next phase

## 21. Step-by-Step UI Mockups

The following mockups show the proposed user journey. The Varanasi names and
times are illustrative layout content, not a claim that generated places,
hours, routes, prices, or provider images have been independently verified.

### Step 1: Enter trip preferences

![Trip form mockup](./docs/itinerary-step-1-trip-form.svg)

### Step 2: Follow agent progress

![Agent progress mockup](./docs/itinerary-step-2-agent-progress.svg)

### Step 3: Review every day and every scheduled place

All days are listed together instead of hiding unselected days behind tabs.
Each place has an action to open its expanded detail card.

![All-days itinerary mockup](./docs/itinerary-step-3-all-days.svg)

### Step 4: Open one place and review all related items

![Expanded place details mockup](./docs/itinerary-place-details-mockup.svg)

The expanded card shows food, photo ideas, and local favorites per place.
Every nested item has its own image, location, and directions action.

## 22. Example Acceptance Demo

Run the app and submit:

```text
Destination: Varanasi
Days: 3
Start time: 09:00
Exploration hours: 8
Pace: Auto
Transport: Cab / Car
Places: Auto
Date: Optional
Budget: Optional or INR 2400
Interests: Heritage, Culture, Food, Photography
```

Acceptance checks:

1. All three day sections are visible on one results page.
2. Each day contains several stops.
3. Every generated stop appears under exactly one day and no rendered list is truncated.
4. Each day fits the available hours or marks overflow optional with a warning.
5. Lunch appears.
6. No place appears on two days.
7. Every place card has an image; each food, photo, and shopping sub-item has its own image, location, and directions link.
8. The full-day route link opens Google Maps.
9. The agent trace shows the complete workflow.
10. The UI clearly labels estimates and unverified details.
11. A fixed place count that cannot fit shows an explicit warning.
12. Changing interests, pace, hours, or transport changes the result.

## 23. Important Product Limitations

The feature must not claim:

- Exact opening hours without verification
- Exact entry prices as facts
- Live weather without weather API data
- Real-time traffic as guaranteed
- Directions or route accuracy in offline areas
- Safety guarantees
- Food recommendations as currently open venues

The feature should:

- Prefer widely recognized places
- Separate AI estimates from verified facts
- Provide fallbacks for external API failures
- Keep other itinerary days unchanged during swap
- Preserve the existing RAG chat and booking flows
- Use EJS throughout

