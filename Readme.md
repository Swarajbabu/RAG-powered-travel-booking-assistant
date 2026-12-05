# Wanderlust

**Wanderlust** is a full-stack vacation rental marketplace, split-payment social travel platform, AI multi-day trip planner, and hybrid Live-DB + Document RAG travel assistant built with **Node.js / Express**, **MongoDB Atlas**, and two **FastAPI Python microservices** (powered by **Google Gemini** and **Groq**).

---

## Table of Contents

1. [Platform Highlights](#platform-highlights)
2. [Screenshots (Desktop & Mobile)](#screenshots-desktop--mobile)
3. [System Architecture](#system-architecture)
4. [Tech Stack](#tech-stack)
5. [Project Structure](#project-structure)
6. [MongoDB Data Models](#mongodb-data-models)
7. [Hybrid Live-DB + Document RAG Assistant](#hybrid-live-db--document-rag-assistant)
8. [Role-Based Access & Admin Console](#role-based-access--admin-console)
9. [Environment Configuration](#environment-configuration)
10. [Local Setup & Running Services](#local-setup--running-services)
11. [Seeded Demo & Admin Accounts](#seeded-demo--admin-accounts)
12. [Route & Endpoint Reference](#route--endpoint-reference)
13. [Automated Testing](#automated-testing)

---

## Platform Highlights

* **Stay Discovery & Interactive Map (`/listings`):** Responsive 3-column desktop / 2-column tablet / 1-column mobile editorial grid, 17 stay categories, amenity & price filters, availability date filtering, live **18% Indian GST** rate toggle, infinite-scroll JSON pagination, Mapbox GL cluster browsing, and AJAX wishlist saving.
* **Real-Time Calendar, Razorpay Checkout & GST Invoices (`/listings/:id/book`, `/bookings`):** Dual-month interactive booking calendar with conflict locking (confirmed stays, active 20-minute booking holds and active 30-minute room-share holds), server-side `Base + 18% GST` pricing with zero hidden fees, Razorpay checkout + HMAC-SHA256 verification + async webhooks, tiered self-service cancellation refunds (`>48h: 100%`, `24–48h: 50%`, `<24h: 0%`), and printable GST receipts.
* **Solo Room Sharing (`/room-shares`):** Companion matching scored across travel style, gender preferences, sleep schedule, and smoking rules, real-time pool chat, and a 30-minute reservation payment lock splitting totals equally across separate traveler checkouts with queued full refunds on unconfirmed dropouts.
* **Car Pooling (`/car-pools`):** Intercity ride sharing with seat capacity management, passenger approval workflow, trip chat, and mutual opt-in driver contact sharing.
* **AI Multi-Day Trip Planner (`/itineraries`):** Generates 1–7 day geocoded itineraries via `ai-planner-service` (Groq + Mapbox coordinates/directions), streaming live multi-stage progress back to `core-app` over internal progress callbacks and Server-Sent Events (SSE), with stop-swapping and place detail views.
* **Hybrid Live-DB + Document RAG Travel Guide (`/api/chat`):** Floating assistant widget combining MongoDB Atlas Vector Search over 11 indexed PDF guides (`services/rag-service/documents/`) with real-time scoped MongoDB read queries (`liveChatContext.js`) for live stays, 18% GST rates, date availability, open pools, and signed-in traveler bookings.
* **Host Analytics & Platform Admin Console (`/host/dashboard`, `/admin`):** Revenue & reservation management for hosts, plus a strict `role === "admin"` control center covering user roles/suspensions, listing moderation/featuring, booking & refund resolution, review/community moderation, microservice health checks, and a persisted `AuditLog`.
* **Authentication & Security:** Passport Local login, 1-click Demo Guest evaluation login (`/guest-login`), Google OAuth 2.0, passwordless 6-digit Email OTP login/verification (10-minute expiry), password reset links, Helmet CSP, Double-Submit CSRF protection (`csrf-csrf`), rate limiting, and `httpOnly` MongoDB-backed sessions (`connect-mongo`).
* **Documentation Portal (`/help`, `/cancellation-policy`, `/privacy`, `/terms`):** Interactive documentation hub grounded directly in `WL-DOC-06` through `WL-DOC-10` with sticky TOC, policy tables, and searchable FAQ accordion.

---

## Screenshots (Desktop & Mobile)

### Explore Stays (Desktop 3-Column Grid & Compact Mobile View)

| Desktop Explore (`1440px`) | Mobile Phone View (`390px`) |
| :---: | :---: |
| ![Explore Desktop](docs/screenshots/explore-desktop.png) | ![Explore Mobile](docs/screenshots/explore-mobile.png) |

### Booking Calendar, Room Shares & Car Pools

| Dual-Month Availability Calendar & GST Summary | Solo Room Shares Hub |
| :---: | :---: |
| ![Booking Calendar Desktop](docs/screenshots/booking-calendar-desktop.png) | ![Room Shares Desktop](docs/screenshots/room-shares-desktop.png) |

| Car Pools Hub | Multi-Day AI Trip Planner |
| :---: | :---: |
| ![Car Pools Desktop](docs/screenshots/car-pools-desktop.png) | ![AI Planner Desktop](docs/screenshots/ai-planner-desktop.png) |

### Admin Control Center, Help Centre & Authentication

| Admin Control Center (`/admin`) | Documentation & Help Centre (`/help`) |
| :---: | :---: |
| ![Admin Console Desktop](docs/screenshots/admin-console-desktop.png) | ![Help Docs Desktop](docs/screenshots/help-docs-desktop.png) |

| Single-Viewport Sign-In (`/login`) |
| :---: |
| ![Login Desktop](docs/screenshots/login-desktop.png) |

---

## System Architecture

```mermaid
flowchart LR
    Client["Browser / Mobile Web (EJS, Bootstrap 5, Mapbox GL, Razorpay)"]
    Core["services/core-app (Express 4, Mongoose 9, Passport, CSRF)"]
    Mongo[("MongoDB Atlas (wanderlust DB + rag_vector_index)")]
    RAG["services/rag-service (FastAPI :8001, MiniLM-L6-v2, Gemini)"]
    Planner["services/ai-planner-service (FastAPI :8002, Groq + Mapbox)"]
    Ext["External APIs: Cloudinary · Razorpay · Mapbox · Google OAuth · SMTP"]

    Client <-->|"HTTP / SSE / AJAX"| Core
    Core <-->|"CRUD & Sessions"| Mongo
    Core <-->|"X-Service-Secret: POST /chat (+ liveContext)"| RAG
    RAG <-->|"Vector Search (rag_documents)"| Mongo
    Core -->|"X-Service-Secret: POST /plan"| Planner
    Planner -.->|"POST /internal/itinerary-progress"| Core
    Core <--> Ext
```

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Core Web App (`services/core-app`)** | Node.js (`22.x`), Express `4.22.3`, EJS + `ejs-mate`, Bootstrap 5, Font Awesome, Mapbox SDK (`@mapbox/mapbox-sdk`) |
| **Database & Storage** | MongoDB Atlas (`mongoose 9.7.4`, `connect-mongo 6.0.0`), Cloudinary (`cloudinary`, `multer-storage-cloudinary`) |
| **Payments & Comms** | Razorpay (`razorpay 2.9.8`, HMAC-SHA256 webhooks & refunds), Nodemailer (`nodemailer 10.6.3`) |
| **Security & Validation** | `passport`, `passport-local-mongoose`, `passport-google-oauth20`, `bcrypt`, `csrf-csrf`, `helmet`, `express-rate-limit`, `joi`, `winston` |
| **RAG Service (`services/rag-service`)** | Python FastAPI, Uvicorn, Pydantic, PyMongo, `pypdf`, `sentence-transformers/all-MiniLM-L6-v2`, NumPy, `httpx` + Google Gemini (`gemini-2.5-flash`) |
| **AI Planner (`services/ai-planner-service`)** | Python FastAPI, Uvicorn, Pydantic, `httpx` + Groq (`openai/gpt-oss-20b`) + Mapbox Geocoding/Directions |
| **Testing** | Jest `30.4.2`, Supertest `7.2.2`, `mongodb-memory-server 11.2.0`, `pytest` |

---

## Project Structure

```text
Ai Rag WanderLust/
├── .env.example                          # Shared environment variable reference
├── Procfile                              # Starts the core service from the repository root
├── docs/
│   └── screenshots/                      # Desktop & mobile UI screenshots
├── shared/
│   └── contracts/                        # Cross-service JSON request/response schemas
│       ├── chat.request.json
│       ├── chat.response.json
│       ├── plan.request.json
│       └── plan.response.json
└── services/
    ├── core-app/                         # Primary Node.js + Express application
    │   ├── app.js                        # App setup, Helmet CSP, CSRF, Passport, route mounting
    │   ├── middleware.js                 # Auth, isAdmin, isActiveAccount, ownership & Joi guards
    │   ├── schema.js                     # Joi request validation schemas
    │   ├── cloudconfig.js                # Cloudinary multer storage setup
    │   ├── config/                       # db, env validation, csrf, logger, email, passport, session
    │   ├── controllers/                  # admin, booking, carPool, chat, host, itinerary, listing, otp, review, roomShare, user
    │   ├── models/                       # User, Listing, Booking, Review, RoomSharePool, CarPool, Itinerary, ItineraryGenerationJob, AuditLog
    │   ├── routes/                       # Express routers mapped cleanly by domain
    │   ├── services/                     # liveChatContext, ragClient, plannerClient, receiptQr
    │   ├── init/                         # Sample Indian destination seed data (data.js, index.js)
    │   ├── utils/                        # createAdmin.js CLI, ExpressError, wrapAsync, bookingHelpers, locationHierarchy
    │   ├── public/                       # Modular page CSS (admin, auth, booking, index, itinerary, pages, show, style, etc.) & client JS
    │   ├── views/                        # EJS templates (admin, bookings, carPools, host, includes, itineraries, layouts, listings, pages, roomShares, users)
    │   └── tests/                        # Jest + Supertest suites
    ├── rag-service/                      # FastAPI Hybrid RAG microservice
    │   ├── main.py                       # /health, /ingest, /chat endpoints
    │   ├── app/                          # config, embeddings, gemini, ingestion, mongo, retrieval
    │   ├── documents/                    # Official Wanderlust PDF documentation (01..11)
    │   ├── notebooks/                    # index_documents helper notebook
    │   └── tests/                        # pytest suite
    └── ai-planner-service/               # FastAPI Multi-Day Trip Planner microservice
        ├── main.py                       # /health, /plan endpoints & strict Pydantic models
        ├── app/                          # config, media, planner
        └── tests/                        # pytest suite
```

---

## MongoDB Data Models

All core collections reside in the `wanderlust` MongoDB Atlas database:

* **`User` (`models/user.js`):** Passport-local credentials, `email`, `googleId`, `authProvider`, `role` (`"user" | "host" | "admin"`), `status` (`"active" | "suspended" | "banned"`), `suspensionReason`, `lastLoginAt`, `emailVerified`, OTP fields, `wishlist`, and `travelProfile` preferences.
* **`Listing` (`models/listing.js`):** Stay details, Cloudinary `image`/`images`, `price`, `category` (17 enums), `owner`, `geometry` (`2dsphere` GeoJSON), `maxGuests`, `bedrooms`, `bathrooms`, `amenities`, `houseRules`, `allowRoomSharing`, `moderationStatus` (`"approved" | "pending" | "paused" | "rejected"`), `moderationNote`, and `isFeatured`.
* **`Booking` (`models/booking.js`):** `listing`, `guest`, `checkIn`, `checkOut`, `guests`, `basePrice`, `taxAmount`, `totalPrice`, `status` (`"pending" | "confirmed" | "cancelled"`), `paymentId`, `razorpayOrderId`, `expiresAt` (30-min lock), cancellation/refund fields (`refundStatus`, `refundId`), and shared-booking references.
* **`Review` (`models/review.js`):** `rating` (1–5), `comment`, `author`, `createdAt`.
* **`RoomSharePool` (`models/roomShare.js`):** Companion split-stay pools with `participants`, payment/refund tracking per co-traveler, pool `messages`, and compatibility attributes.
* **`CarPool` (`models/carPool.js`):** Shared rides with `driver`, `origin`, `destination`, `departureAt`, `availableSeats`, `pricePerSeat`, `passengers`, `messages`, and `driverContactSharedAt`.
* **`Itinerary` & `ItineraryGenerationJob` (`models/itinerary.js`, `models/itineraryGenerationJob.js`):** Saved multi-day stops, estimated cost ranges, geocoded coordinates, plus background job stage tracking with TTL expiration.
* **`AuditLog` (`models/auditLog.js`):** Tracks every admin action (`admin`, `action`, `targetModel`, `targetId`, `reason`, `metadata`, timestamps).

---

## Hybrid Live-DB + Document RAG Assistant

Rather than indexing volatile prices and booking holds into static vector embeddings, the Travel Guide chatbot fuses **live MongoDB context** with **Atlas Vector Search**:

1. `POST /api/chat` in `services/core-app/controllers/chat.js` calls `buildLiveChatContext()` (`services/core-app/services/liveChatContext.js`), which inspects intent and the user's current `pageContext` URL (e.g. `/listings/:id`).
2. Fixed, parameterized read-only Mongoose queries fetch:
   * Public approved stays (`moderationStatus` not in `pending | paused | rejected`), 18% GST totals, and conflict-checked date availability windows (without leaking other guests' PII).
   * Open `RoomSharePool` groups and upcoming `CarPool` rides.
   * **Strictly session-scoped** user data (`bookings`, `wishlist`, `itineraries`, or host stats) only when `req.user` is logged in; anonymous personal requests return `{ authRequired: true }`.
   * Platform KPI metrics only when `req.user.role === "admin"`.
3. `ragClient.js` forwards `liveContext` with `X-Service-Secret` to `services/rag-service/main.py`.
4. `rag-service` retrieves matching PDF chunks from `rag_documents` (`MIN_RELEVANCE_SCORE = 0.55`) and passes both `<live_database_data>` and `<retrieved_documents>` into Gemini (`app/gemini.py`), distinguishing `"Live Platform Data"` from PDF documentation sources in the response.

---

## Role-Based Access & Admin Console

* **`isAdmin` Middleware (`services/core-app/middleware.js`):** Strictly enforces `req.user.role === "admin"` on `/admin/*` (demo `guest_user` privileges in `hasAdminOrDemoPrivilege` are explicitly isolated from the Admin Console).
* **`isActiveAccount` Middleware (`services/core-app/app.js`):** Immediately ends sessions and blocks login for `"suspended"` or `"banned"` accounts with the recorded `suspensionReason`.
* **Admin Sections (`/admin`):**
  * **Overview (`/admin`):** Revenue, users, stays, community/AI counts, live microservice health pings (`core-app`, `rag-service`, `ai-planner-service`), and recent bookings/audit logs.
  * **Users (`/admin/users`):** Search/filter, role management (with self-demotion guard), account suspend/ban/reactivate with reason (with self-lockout guard), and manual email verification.
  * **Stays (`/admin/listings`):** Moderation status (`approved`, `pending`, `paused`, `rejected`), featured stay toggle, and protected deletion (blocked while active future confirmed bookings exist).
  * **Bookings & Refunds (`/admin/bookings`):** Search by booking/payment ID or guest/stay, force-update status, and record `refundStatus` + `refundId`.
  * **Reviews & Community (`/admin/reviews`, `/admin/community`):** Remove policy-violating reviews, close room-share/car-pool entries, and inspect AI generation jobs.
  * **Audit Log (`/admin/audit-logs`):** Filterable history of every administrative change.

---

## Environment Configuration

Copy `.env.example` to `.env` at the repository root (each Python service also reads its own local `.env` or falls back to root `.env`).

### Required by `services/core-app` (`config/validateEnv.js`)
| Variable | Purpose |
| :--- | :--- |
| `SECRET` | Express session & CSRF cookie signing secret |
| `MONGODB_ATLAS` | MongoDB Atlas connection string (`wanderlust` database) |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Property image uploads & WebP CDN delivery |
| `MAP_TOKEN` | Mapbox geocoding, cluster maps & route rendering |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay checkout orders, verification & refunds |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Google OAuth 2.0 authentication |

### Optional & Microservice Variables
| Variable | Default / Purpose |
| :--- | :--- |
| `PORT` | Core-app HTTP port (default `8080`, commonly `8081` locally) |
| `ENABLE_DEMO_MODE` | Explicit opt-in for the isolated demo account outside production |
| `RAZORPAY_WEBHOOK_SECRET` | Webhook HMAC signature verification |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Nodemailer SMTP delivery (falls back to Winston email stub in dev/test) |
| `DEMO_HOST_PASSWORD`, `DEMO_GUEST_PASSWORD` | Override seeded host/guest passwords |
| `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Used by `init/index.js` and `utils/createAdmin.js` |
| `RAG_SERVICE_URL`, `RAG_SERVICE_SECRET`, `RAG_CHAT_ENABLED`, `RAG_REQUEST_TIMEOUT_MS` | RAG microservice connection (`http://127.0.0.1:8001` or `:8000`) |
| `GEMINI_API_KEY`, `GEMINI_MODEL`, `EMBEDDING_MODEL`, `ATLAS_VECTOR_INDEX` | `rag-service` LLM, embeddings & Atlas vector index name (`rag_vector_index`) |
| `PLANNER_SERVICE_URL`, `PLANNER_SERVICE_SECRET`, `PLANNER_REQUEST_TIMEOUT_MS` | AI Trip Planner connection (`http://127.0.0.1:8002`) |
| `PLANNER_PROGRESS_CALLBACK_URL`, `PLANNER_GROQ_MODEL`, `GROQ_API_KEY` | Planner callback endpoint & Groq model (`openai/gpt-oss-20b`) |

---

## Local Setup & Running Services

### 1. Core App (`services/core-app`)
```powershell
cd services/core-app
npm ci

# Optional: set SEED_MONGODB_URI for an isolated demo server and set ADMIN_PASSWORD.
# This resets core sample collections in the wanderlust_demo database.
npm run seed

# Set ADMIN_USERNAME and ADMIN_EMAIL before running this command.
# Set ADMIN_PASSWORD when creating a new administrator.
node utils/createAdmin.js

# Start core-app
npm start
```

### 2. RAG Service (`services/rag-service`)
```powershell
cd services/rag-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8001
```
*(Ensure `RAG_SERVICE_URL` in root `.env` matches the port you launch, e.g. `http://127.0.0.1:8001`, and index `services/rag-service/documents/*.pdf` via `/ingest` or `notebooks/index_documents.ipynb` into `wanderlust.rag_documents` with Atlas vector index `rag_vector_index`.)*

### 3. AI Trip Planner Service (`services/ai-planner-service`)
```powershell
cd services/ai-planner-service
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8002
```

---

### Operational checks before payment traffic

Use a MongoDB replica set or sharded cluster. Core reservations, itinerary publication, and refund state use MongoDB transactions. Do not run mixed core revisions while changing payment and inventory behavior. Audit existing overlapping reservations and unresolved payments before the deployment.

Set the same `PLANNER_PROGRESS_CALLBACK_URL` in the core app and planner service. The planner forwards progress only to that configured endpoint. Use `GET /health` for liveness and `GET /ready` for the core database and RAG index readiness checks. The RAG readiness identity needs permission to list search index metadata and read corpus records.

Set PUBLIC_APP_ORIGIN to the canonical HTTPS origin in production. Password reset emails use this explicitly configured origin. Confirm that staging SMTP, OAuth consent and secure session cookies are configured before enabling sign-in traffic.

Schedule `npm run reconcile:payments` from `services/core-app` with the intended MongoDB and Razorpay credentials. The command expires abandoned room-share locks, requests and refreshes queued refunds, and reports captured payments that need staff review. Review unresolved records in the `paymentreconciliations` collection against the provider dashboard before issuing a manual refund. Verify the scheduled job against a staging database and Razorpay test credentials before activating it in production.

## Seeded Demo & Admin Accounts

Demo seed accounts are created in the isolated `wanderlust_demo` database. Set the core app connection to that database when testing seeded stays. Admin creation requires an explicitly supplied password. The admin CLI matches both the username and email before promoting an existing account.
---

## Route & Endpoint Reference

### Core App (`services/core-app`)

| Domain | Endpoints | Access |
| :--- | :--- | :--- |
| **System** | `GET /`, `GET /health`, `GET /api/health`, `GET /favicon.ico` | Public |
| **Auth & Profile** | `GET/POST /signup`, `GET/POST /login`, `GET/POST /guest-login`, `GET /logout`, `GET/POST /forgot-password`, `GET/POST /reset-password/:token`, `GET /auth/google`, `GET /auth/google/callback`, `GET/POST /login/otp/request`, `GET/POST /login/otp/verify` | Public / Guest |
| **Wishlist & Profile** | `POST /listings/:id/wishlist`, `GET /wishlist`, `GET/PATCH /profile` | Authenticated |
| **Listings & Reviews** | `GET /listings`, `GET /listings/:id`, `GET /listings/new`, `POST /listings`, `GET /listings/:id/edit`, `PUT/DELETE /listings/:id`, `POST /listings/:id/reviews`, `DELETE /listings/:id/reviews/:reviewId` | Public read; Verified/Owner/Author mutations |
| **Bookings & Checkout** | `GET /listings/:id/book`, `POST /listings/:id/bookings`, `GET /listings/:id/bookings/booked-dates`, `GET /bookings`, `PATCH /bookings/:bookingId/edit-dates\|cancel\|confirm\|guest-confirm`, `GET /bookings/:bookingId/checkout\|receipt`, `POST /bookings/:bookingId/verify-payment`, `POST /webhooks/razorpay`, `DELETE /bookings/guest-clear` | Authenticated / Guest / Owner / HMAC Webhook |
| **Room Shares** | `GET/POST /room-shares`, `GET/POST /listings/:id/room-shares(/new)`, `GET /room-shares/:poolId(/sync\|checkout\|messages)`, `POST /room-shares/:poolId/(select-stay\|join\|lock\|verify-payment\|messages)`, `PATCH /room-shares/:poolId/(participants/:participantId\|cancel)` | Public browse; Verified / Member actions |
| **Car Pools** | `GET/POST /car-pools`, `GET /car-pools/new`, `GET /car-pools/:tripId`, `POST /car-pools/:tripId/(join\|messages\|contact)`, `PATCH /car-pools/:tripId/passengers/:passengerId` | Public browse; Verified / Driver actions |
| **AI Itineraries** | `GET /itineraries`, `GET /itineraries/new`, `POST /itineraries/generate`, `GET /itineraries/generation/:jobId(/status\|events)`, `GET/DELETE /itineraries/:id`, `GET /itineraries/:id/days/:dayNumber/stops/:order`, `POST .../swap`, `POST /internal/itinerary-progress` | Authenticated (`POST /internal/itinerary-progress` internal) |
| **Host Dashboard** | `GET /host/dashboard` | Authenticated |
| **Admin Console** | `GET /admin`, `GET /admin/(users\|listings\|bookings\|reviews\|community\|audit-logs)`, `PATCH /admin/users/:id/(role\|status\|verify)`, `PATCH /admin/listings/:id/(moderation\|feature)`, `DELETE /admin/listings/:id`, `PATCH /admin/bookings/:id/(status\|refund)`, `DELETE /admin/reviews/:id`, `PATCH /admin/(room-shares\|car-pools)/:id/close` | Strict `role === "admin"` |
| **RAG Chat & Docs** | `POST /api/chat`, `GET /help`, `GET /cancellation-policy`, `GET /privacy`, `GET /terms` | Public (scoped user context if signed in) |

### Python Microservices
* **`services/rag-service`:** `GET /health`, `POST /ingest` *(PDF multipart + `X-Service-Secret`)*, `POST /chat` *(JSON + `X-Service-Secret`)*
* **`services/ai-planner-service`:** `GET /health`, `POST /plan` *(JSON + `X-Service-Secret`)*

---

## Automated Testing

* **Core App (Jest + Supertest + In-Memory MongoDB):**
  ```powershell
  cd services/core-app
  npm test
  ```
* **RAG Service (`pytest`):**
  ```powershell
  cd services/rag-service
  .\.venv\Scripts\python.exe -m pytest -q
  ```
* **AI Planner Service (`pytest`):**
  ```powershell
  cd services/ai-planner-service
  .\.venv\Scripts\python.exe -m pytest -q
  ```
