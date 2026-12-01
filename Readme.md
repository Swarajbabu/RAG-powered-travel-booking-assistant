<div align="center">

# 🏡 Wanderlust

### Discover a stay. Match with travel companions. Plan with AI. Travel with confidence.

A production-grade, full-stack vacation rental & solo travel companion matching platform — built end-to-end with Node.js, Express, MongoDB Atlas, EJS Mate, Google Gemini AI, Mapbox GL geocoding, Cloudinary image storage, multi-account Razorpay split payments, and a 41-test Jest suite.

[![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Express.js](https://img.shields.io/badge/Express.js-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![EJS](https://img.shields.io/badge/EJS-B4CA65?style=for-the-badge&logo=ejs&logoColor=black)](https://ejs.co/)
[![Passport.js](https://img.shields.io/badge/Passport.js-34E27A?style=for-the-badge&logo=passport&logoColor=white)](https://www.passportjs.org/)
[![Razorpay](https://img.shields.io/badge/Razorpay-0C2451?style=for-the-badge&logo=razorpay&logoColor=white)](https://razorpay.com/)
[![Google Gemini AI](https://img.shields.io/badge/Google_Gemini_AI-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev/)
[![Mapbox](https://img.shields.io/badge/Mapbox_GL-000000?style=for-the-badge&logo=mapbox&logoColor=white)](https://www.mapbox.com/)
[![Jest](https://img.shields.io/badge/Jest_41_Tests-C21325?style=for-the-badge&logo=jest&logoColor=white)](https://jestjs.io/)
[![Live Demo](https://img.shields.io/badge/Live_Demo-wanderlust.swarajvecha.in-fe424d?style=for-the-badge&logo=google-chrome&logoColor=white)](https://wanderlust.swarajvecha.in/)

[![GitHub Repo stars](https://img.shields.io/github/stars/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application?style=flat-square)](https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application/stargazers)
[![GitHub last commit](https://img.shields.io/github/last-commit/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application?style=flat-square)](https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application/commits/main)
[![Open Issues](https://img.shields.io/github/issues/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application?style=flat-square)](https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application/issues)

[**🌐 Live Demo**](https://wanderlust.swarajvecha.in/) · [**Report Bug**](https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application/issues) · [**Request Feature**](https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application/issues)

</div>

---

## 📸 Project Preview

| Feature / Page | Description |
|---|---|
| **Homepage & Infinite Scroll** | Lazy loading with `IntersectionObserver`, dynamic GST tax calculator toggle, Mapbox cluster map view |
| **Solo Room Shares & Match** | State & City cascading stay discovery, compatibility scoring, live pool chat, multi-account split payments |
| **AI Travel Planner** | Personalized multi-day custom itineraries powered by Google Gemini AI with interactive Mapbox route maps |
| **AI Travel Chatbot** | 24/7 floating assistant with contextual recommendations and itinerary suggestions |
| **Listing Details & Reviews** | Real-time calendar availability, verified guest reviews gated by completed stays, host profile |
| **Booking & Split Checkout** | Individual Razorpay checkouts per co-traveler, partial booking reservation locks, automated cancellation refunds |
| **Wishlist & User Profile** | Instant AJAX save/heart stays, travel preferences (gender, sleep schedule, smoking rule) |
| **Host Dashboard** | Occupancy metrics, revenue analytics, listing lifecycle management, booking approvals |

### AI itinerary planner: visual walkthrough

The following are EJS interface mockups, not screenshots of the live page. The
Varanasi places, timings, routes, costs, and sample images illustrate the
layout only. The first implementation slice now renders all days and
per-place recommendations; progress tracking, verified details, and cost data
remain future work. Generated details must be labeled as estimates unless
verified by a provider.

#### Step 1 — Enter trip preferences

The traveler selects destination, dates, daily hours, pace, transport, budget,
and interests. Optional preferences can refine the suggestions.

<img src="./docs/itinerary-step-1-trip-form.svg" alt="Trip form mockup showing destination, duration, pace, transport, budget, and interests" width="100%">

#### Step 2 — Follow the agent workflow

The progress view shows what the planner is doing, which stages have
completed, and whether a day needs another validation pass.

<img src="./docs/itinerary-step-2-agent-progress.svg" alt="Agent workflow mockup showing each itinerary planning stage" width="100%">

#### Step 3 — Review every day and scheduled place

The results page lists **all days and all returned stops together** without
hiding days behind tabs. Each stop displays its related recommendations.

<img src="./docs/itinerary-step-3-all-days.svg" alt="Itinerary results mockup listing all days and scheduled places" width="100%">

#### Step 4 — Expand a place for its related recommendations

Each place includes its own food suggestions, photo ideas, and local
shopping/favorite items. Every related item has an image, location, and its own
directions action.

<img src="./docs/itinerary-place-details-mockup.svg" alt="Expanded place details mockup with individually linked food, photo, and shopping suggestions" width="100%">

### Planner architecture

```text
EJS trip form
  -> Express validation, login, CSRF, and rate limit
  -> Private FastAPI itinerary planner
       -> preference analysis
       -> place discovery
       -> geographic day clustering
       -> time and meal scheduling
       -> place/food/photo/shopping enrichment
       -> cost and date warnings
       -> completeness and schedule validation
  -> Save the validated itinerary in MongoDB
  -> EJS renders every day, stop, and nested recommendation
```

The existing application already has Express/EJS itinerary pages, a Python
planner service, MongoDB persistence, Gemini integration, and Mapbox
geocoding/routing. The current slice adds per-place recommendations, Commons
images with a local fallback, directions links, and all-days EJS rendering.
Remaining phases do not replace EJS with React or rewrite booking or RAG.

### Result completeness and data rules

- Render every day, stop, meal, and nested recommendation returned by the
  validated planner response. Preserve the service order and do not silently
  filter or truncate the output.
- Do not repeat a place across trip days. Show an explicit warning when an
  item cannot be fully validated rather than hiding it.
- Every place has 2–3 nearby food recommendations and 1–3 photo ideas/spots.
  Each nested item has its own image, image credit, location, and directions.
- Local shopping/favorite suggestions are also associated with each place.
  Their images are representative; do not imply that products are in stock.
- Build directions links in code. Use real coordinates when available and a
  Google Maps search URL when coordinates are unavailable.
- Mark prices, opening information, travel times, and AI recommendations as
  estimates unless a reliable source verifies them.
- Use an attributed image provider when available and a local placeholder as
  the final fallback.

### Implementation plan

| Phase | Work | Completion checks |
|---|---|---|
| 1. Confirm contracts | Finalize request/response fields and keep the existing Node/Express/EJS + FastAPI + MongoDB stack | Example request and response validate against shared JSON contracts |
| 2. Validate input | Add server-side Pydantic and Express validation for destination, days, hours, interests, and time windows | Invalid requests produce useful field errors; valid form data maps to the planner contract |
| 3. Build integrations | Add directions URL generation, geocoding, image fallback/credits, distance, and optional weather adapters | Unit tests cover URL mapping, missing coordinates, image failures, and provider timeouts |
| 4. Implement planner stages | Add preference, discovery, route, scheduler, enrichment, budget/weather, and validator stages with shared state and agent trace | Mocked planner tests verify stage order, no duplicate places, time limits, and day-only retries |
| 5. Add API workflow | Connect EJS routes to the planner, expose progress, caching, and swap-one-place behavior | Auth, CSRF, rate-limit, timeout, cache, ownership, and swap tests pass |
| 6. Build EJS pages | Update the form, progress panel, all-days results, reusable item cards, warnings, maps, and print layout | UI renders all returned days/stops and every nested item; responsive and accessibility checks pass |
| 7. Validate and document | Run Varanasi demo, focused/full tests, and update API/setup docs | Acceptance checklist passes; limitations and provider attribution are clear |

The mockups illustrate the broader planned experience; they do not imply that
the remaining progress, lunch, cost, weather, or verified-provider features
are already implemented.

### Acceptance checklist

- [x] Show all generated day sections on the same results page.
- [x] Render every stop returned for each day, without a display limit.
- [x] Ensure a place appears on at most one day.
- [x] Fit scheduled stops into the requested day window, or flag overflow.
- [ ] Include a lunch slot and daily cost/travel summaries.
- [x] Include food, photo, and local-favorite subitems under every place.
- [x] Give every item its own image/fallback, location, credit, and directions.
- [ ] Make progress, warnings, and retry status understandable to the traveler.
- [x] Keep every recommendation clearly labeled as an estimate when unverified.
- [ ] Pass focused planner, route, image-fallback, EJS, and API tests.

See the [AI itinerary planner guide](./AI_ITINERARY_PLANNER.md) for the
full agent design, detailed schemas, service failure handling, local commands,
and implementation/test details.

---

## 📑 Table of Contents

- [AI Personalized Itinerary Planner Documentation](./AI_ITINERARY_PLANNER.md)
- [AI itinerary planner visual walkthrough](#ai-itinerary-planner-visual-walkthrough)
- [About The Project](#-about-the-project)
- [RAG Chatbot & Authentication Walkthrough](#-rag-chatbot--authentication-walkthrough)
- [Key Features](#-key-features)
  - [👥 Solo Room Sharing & Companion Matching](#-solo-room-sharing--companion-matching)
  - [🤖 AI Travel Planner & Chatbot](#-ai-travel-planner--chatbot)
  - [🏡 Property Listings & Infinite Scroll](#-property-listings--infinite-scroll)
  - [💳 Bookings, Multi-Account Split Payments & Refunds](#-bookings-multi-account-split-payments--refunds)
  - [⭐ Verified Reviews & Wishlist](#-verified-reviews--wishlist)
  - [🔐 Authentication & Authorization](#-authentication--authorization)
  - [📱 Fully Responsive Cross-Device UI](#-fully-responsive-cross-device-ui)
- [Tech Stack](#-tech-stack)
- [Architecture](#-architecture)
- [Application Flow & Sequence Diagrams](#-application-flow--sequence-diagrams)
- [Database Design](#-database-design)
- [API / Routes](#-api--routes)
- [Project Structure](#-project-structure)
- [Installation & Setup](#-installation--setup)
- [Environment Variables](#-environment-variables)
- [Running Locally](#-running-locally)
- [Testing](#-testing)
- [Security & Performance](#-security--performance)
- [Author & License](#-author--license)

---

## 🧭 About The Project

**Wanderlust** is a vacation rental and social travel platform that goes beyond standard booking portals. It solves real-world challenges faced by both property hosts and solo travelers:

1. **The Solo Travel Cost Barrier:** Solo travelers often pay the full price of a double room or hesitate to travel alone. Wanderlust introduces a dedicated **Solo Room Sharing & Companion Match** engine where travelers post stay requests, filter by **State → City → Stay**, match via an intelligent compatibility algorithm, collaborate in real-time pool chats, and split booking payments directly across their individual Razorpay accounts.
2. **Double-Booking & Split Payment Integrity:** Accommodations are reserved under a **Payment Lock** window (30-minute TTL). If Member A pays ₹1,500 and Member B hasn't paid yet, the pool remains in `partially_booked` status; only when all co-travelers complete their payment is the room confirmed. If a member becomes unresponsive, the initiator can cancel with automated refund tracking.
3. **AI-Powered Travel Discovery:** Integrated with **Google Gemini AI**, Wanderlust automatically generates tailored multi-day travel itineraries complete with morning/afternoon/evening stops, hotel stays, budgets, and Mapbox visual route maps.
4. **Smooth Performance & Lazy Loading:** The homepage replaces clunky pagination buttons with smooth infinite scroll lazy loading via `IntersectionObserver`, coupled with dynamic 18% GST tax toggle synchronization.

---

## 🤖 RAG Chatbot & Authentication Walkthrough

This walkthrough follows the two flows that make the travel assistant useful and safe: how a question is grounded in Wanderlust's own documents, and how people create and use accounts.

### How the RAG chat works

```text
Browser chatbot
  -> core-app POST /api/chat (session + CSRF, public endpoint)
  -> rag-service POST /chat (X-Service-Secret, private service-to-service call)
  -> sentence-transformers embedding
  -> MongoDB Atlas Vector Search on wanderlust.rag_documents
  -> Gemini answer grounded in the retrieved PDF passages
  -> answer and source file/page references back to the browser
```

The browser never receives the internal service secret. RAG chat is available without signing in; the core app forwards its session ID and the UI's recent turns, but the service does not persist conversations and currently grounds each answer on the current question and retrieved PDF passages. It is separate from Passport authentication, and a RAG outage does not prevent browsing or booking.

#### 1. Configure services

Use Node.js 18–22 for `core-app` (per its `package.json`) and Python 3.10 or later for `rag-service`. Create a MongoDB Atlas database user and connection string, a Google Gemini API key, and a long random service secret. Configure Atlas Network Access to allow the machines running the app and RAG service.

From the repository root, copy `.env.example` to `.env`, then edit it with your local credentials. Set at least:

```powershell
Copy-Item .env.example .env
```

```dotenv
MONGODB_ATLAS=mongodb+srv://<user>:<password>@<cluster>/wanderlust
SECRET=<long-random-session-and-csrf-secret>
GEMINI_API_KEY=<your-gemini-api-key>
RAG_SERVICE_URL=http://localhost:8000
RAG_SERVICE_SECRET=<shared-random-service-secret>
RAG_CHAT_ENABLED=true
```

The RAG service loads `services/rag-service/.env` first and the repository-root `.env` for any missing values. If you also create a service-specific `.env`, set the **same** `MONGODB_ATLAS`, `GEMINI_API_KEY`, and `RAG_SERVICE_SECRET` values there. Keep secrets out of source control.

MongoDB Atlas must have a Vector Search index named `rag_vector_index` on database `wanderlust`, collection `rag_documents`. Configure its vector field as `embedding`, with **384 dimensions** and **cosine** similarity. This matches the `sentence-transformers/all-MiniLM-L6-v2` model used to embed documents and questions.

The core app validates additional settings at startup, including `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `MAP_TOKEN`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL`. For local Google sign-in, register `http://localhost:8080/auth/google/callback` as an authorized redirect URI and use that value for `GOOGLE_CALLBACK_URL`. Set `PORT` if you want the core app on a different port, and update the callback URL to match.

#### 2. Install and start the RAG service

In PowerShell, from the repository root:

```powershell
py -m venv services\rag-service\.venv
.\services\rag-service\.venv\Scripts\python -m pip install -r services\rag-service\requirements.txt
.\services\rag-service\.venv\Scripts\python -m uvicorn main:app --app-dir services\rag-service --reload --port 8000
```

The first startup downloads the sentence-transformer model. Check `http://localhost:8000/health`; a healthy service returns `{"status":"ok"}`.

#### 3. Index the provided guides

The PDFs in `services/rag-service/documents/` are the chatbot's knowledge base. Ingest each PDF with the RAG service's local Swagger page at `http://localhost:8000/docs`: open `POST /ingest`, provide the matching `X-Service-Secret` header, select a PDF, and execute. The endpoint accepts one PDF per request (maximum 25 MB). It extracts text page-by-page, splits it into overlapping chunks, stores 384-value embeddings and source/page metadata in Atlas, and removes stale chunks for that same file.

`POST /ingest` is not routed through `core-app` and is protected by the internal service secret, not by a browser login or an application admin-role check. Keep the RAG service private; only trusted internal tooling should be able to call this endpoint.

#### 4. Start the web app and try a question

In a second PowerShell window:

```powershell
Set-Location services\core-app
npm ci
npm run dev
```

Open `http://localhost:8080`, open the floating travel assistant, and ask a question answerable from an ingested guide, such as a question about room sharing or a listed policy. The UI displays the answer and source document references. If the retrieved passages are insufficient, the assistant says it could not find reliable information rather than inventing an answer.

The browser sends the message to `POST /api/chat`. The core app validates the message, applies a 20-request-per-10-minute rate limit, includes its service secret in the internal request, and enforces a 10-second default timeout. Set `RAG_CHAT_ENABLED=false` to turn off chat. The internal FastAPI `POST /chat` independently requires the matching `X-Service-Secret`.

#### How account sign-in works

The core app uses Passport and Mongo-backed sessions; the RAG service secret is not a user credential.

1. **Create an account:** open `/signup` and submit a username, email, and password. Passport Local Mongoose stores a password hash. The app creates a six-digit OTP, stores only its bcrypt hash with a 10-minute expiry, emails the code, and starts a session.
2. **Verify email:** submit the code at `/login/otp/verify`. A correct, unexpired OTP is cleared and marks the account's email verified. Local signup's session is established before verification, but operations guarded by `isEmailVerified` redirect to verification until the email is confirmed.
3. **Sign in:** use `/login` for username/password, `/login/otp/request` followed by `/login/otp/verify` for passwordless email sign-in, or `/auth/google` for Google OAuth. Google OAuth creates or links an account by email and marks it verified. Set up the Google OAuth client and callback URI in the environment before using Google sign-in.
4. **Recover access:** `/forgot-password` sends a reset link when the email exists. The response is intentionally generic; the random reset token expires after one hour. Submitting a new password clears the token.
5. **Sign out:** `/logout` ends the Passport login session. `/guest-login` is also available for demo/evaluation access.

Sessions are stored in MongoDB via `connect-mongo`; the session cookie is HTTP-only and lasts seven days. Production cookies are secure by default (`COOKIE_SECURE` can explicitly override this). State-changing browser requests use CSRF protection. Password, password-reset, and OTP endpoints are rate-limited outside tests (10 attempts per 15 minutes for local auth/reset; 5 per 15 minutes per IP and email for OTP). Google OAuth and guest login use their own flows. `SMTP_USER` and `SMTP_PASS` enable actual email delivery; without them, the development email transport writes message contents to the app log for local testing.

To verify the relevant flows, run `npm test -- --runTestsByPath tests/auth.test.js tests/chat.test.js` from `services/core-app`, and run `pytest` from `services/rag-service`. The core-app chat tests mock the Python call; they do not replace a live Atlas/Gemini end-to-end check.

---

## ✨ Key Features

### 👥 Solo Room Sharing & Companion Matching
- **Interactive On/Off Toggle Mode:** Clean toggle button (`Post Solo Room Share` [ON / OFF]) that reveals or hides the submission drawer smoothly.
- **Cascading State & City Hierarchy:** Automatic geographic grouping (`1. State` → `2. City` → `3. Specific Stay`). Only states with valid properties are displayed, dynamically populating matching cities and share-enabled listings without clutter.
- **Flexible Request Creation:** Post stay requests either with a specific stay chosen upfront OR select State & City to decide the property collaboratively inside the pool chat.
- **Compatibility Scoring Engine (`services/companionMatcher.js`):** Matches travelers based on travel personality, companion gender preferences (`Open to Any Gender` / `Same Gender Only`), smoking preferences (`Non-Smoker Only` / `Smoker Friendly` / `No Preference`), sleep schedules (`Early Riser` / `Night Owl` / `Flexible`), and target budgets.
- **Real-Time Group Chat:** Built-in chat room for every pool where verified participants discuss travel dates, activities, and stay choices before committing funds.
- **Multi-Account Split Payments:** Seamless split payments where each traveler pays their proportional share (e.g. 50/50 split of ₹3,000 = ₹1,500 each) via their own Razorpay account.
- **Partial Booking & Reservation Lock (30-Min TTL):** Prevents date collision while awaiting companion payments. Confirmed only when all co-travelers pay.
- **Cancellation & Unresponsive Member Flow:** If a companion fails to complete payment or abandons the pool, the initiator can cancel the request with structured reasons and claim their refund.

### 🤖 AI Travel Planner & Chatbot
- **Multi-Agent AI Itinerary Suggestions:** Parallel Gemini specialists suggest attractions, local food, shopping ideas, and photography/adventure stops. Travelers can choose automatic place counts, places per day, or a trip total.
- **Mapbox Stop Map:** Geocoded recommendations appear as markers when coordinates are available. The current planner does not verify venue hours/prices, calculate route durations, or provide place photos; it labels these limitations in saved plans.
- **Grounded RAG Chatbot:** A floating chat UI sends questions through `core-app` to a private FastAPI service, retrieves relevant PDF chunks with MongoDB Atlas Vector Search, and generates Gemini answers with document/page citations.

### 🏡 Property Listings & Infinite Scroll
- **Infinite Scroll Lazy Loading:** Responsive grid that asynchronously fetches the next batch of properties (`/listings?format=json&page=...`) using `IntersectionObserver`, with fallback "Load More Stays" button and spinner.
- **Dynamic 18% GST Tax Switch:** Real-time price display toggle displaying total cost including taxes across all dynamically loaded cards.
- **Dual View Modes:** Seamlessly switch between the responsive Card Grid view and the interactive Mapbox Cluster Map view.
- **17 Curated Categories:** Instant filtering across Iconic Cities, Mountains, Castles, Amazing Pools, Camping, Farms, Arctic, Beach, and more.
- **Cloudinary Image Management:** Optimized image uploads with automated format conversion and thumbnail generation.
- **Mapbox Forward Geocoding:** Auto-computes latitude and longitude coordinates from plain text addresses.

### 💳 Bookings, Multi-Account Split Payments & Refunds
- **Server-Side Price Calculation:** Server strictly computes nights × nightly rate + taxes — client price tampering is impossible.
- **Real-Time Calendar Availability:** Flatpickr calendar automatically disables already-booked dates to prevent collision.
- **Razorpay Payment Verification:** Payment signatures are verified server-side with HMAC-SHA256 before marking bookings as confirmed.
- **Automated Cancellation Refund Policy:** Graded refund tiers (100% refund > 48h before check-in, 50% within 24-48h, non-refundable < 24h).
- **Printable Invoices & Receipts:** Clean booking receipt views (`/bookings/:id/receipt`) with QR verification.

### ⭐ Verified Reviews & Wishlist
- **Gated Verified Stay Reviews:** Only travelers with a **confirmed** booking whose checkout date has passed can submit a review and 1-5 star rating.
- **Instant Wishlist (Save to Favorites):** One-click AJAX heart button on property cards, organized in a dedicated `/profile/wishlist` dashboard.

### 🔐 Authentication & Authorization
- **Multi-Strategy Passport Auth:** Username + password, Google OAuth 2.0, and passwordless email OTP, with email verification during local signup and expiring password-reset links.
- **Persistent Sessions & Guarded Actions:** MongoDB-backed sessions, CSRF protection, rate-limited authentication routes, verified-email checks, and ownership/participant authorization.
- **Strict Role-Based Middleware:** Ownership verification for editing/deleting listings, review author checks, and booking participant authorization.
- **Session Persistence with Shared Mongo Client:** Sessions stored via `connect-mongo` using a shared client promise with Mongoose to prevent duplicate connections and Windows DNS SRV lookup timeouts.

### 📱 Fully Responsive Cross-Device UI
- Optimized for **Mobile (< 576px)**, **Tablet (576px - 991px)**, **Laptop (992px - 1399px)**, and **Large Screens (1400px+)**.
- Mobile-friendly horizontal swipe tabs for itinerary days (Day 1..Day 14).
- Floating chatbot panel adapts intelligently to mobile viewport heights without overflowing.
- Mapbox maps stack neatly on mobile while staying sticky on desktop viewports.

---

## 🧰 Tech Stack

| Category | Technology | Purpose |
|---|---|---|
| **Runtime** | Node.js (v18–v22) | Supported JavaScript server runtime for `core-app` |
| **Web Framework** | Express.js | Robust HTTP routing, middleware pipeline, REST APIs |
| **Database & ODM** | MongoDB Atlas & Mongoose | Scalable document database with schema validation and population |
| **AI Integration** | Google Gemini AI (`@google/genai`) | Intelligent multi-day itinerary generation & travel chatbot |
| **Template Engine** | EJS + `ejs-mate` | Modular server-rendered views with layouts and partials |
| **Authentication** | Passport.js (`local`, `google-oauth20`) | Username/password, Google OAuth, and session serialization |
| **Session Management** | `express-session` + `connect-mongo` | Resilient, distributed session storage sharing Mongoose client |
| **Payment Gateway** | Razorpay Node SDK | Split payments, order creation, and HMAC-SHA256 signature verification |
| **Maps & Geocoding** | Mapbox GL JS & SDK | Interactive vector maps, cluster pins, and coordinate geocoding |
| **Image Storage** | Cloudinary & Multer | Cloud asset storage, image optimization, and CDN delivery |
| **Input Validation** | Joi | Strict schema validation for listings, reviews, bookings, and room shares |
| **Security & Headers** | Helmet, `csrf-csrf`, `express-rate-limit` | Content Security Policy, double-submit cookie CSRF, and rate throttling |
| **Testing** | Jest, Supertest, `mongodb-memory-server` | 41 unit & integration tests covering auth, bookings, room shares, AI, reviews |

---

## 🏗️ Architecture

```mermaid
flowchart TD
    Client["Client Devices (Mobile / Tablet / Desktop)"] -->|HTTPS Requests| ExpressApp["Express Application (app.js)"]
    
    subgraph SecurityPipeline ["Security & Session Pipeline"]
        Helmet["Helmet (CSP Headers)"]
        RateLimit["Rate Limiting"]
        CSRF["Double-Submit CSRF (csrf-csrf)"]
        Session["express-session + connect-mongo"]
    end
    ExpressApp --> SecurityPipeline
    
    subgraph RoutingLayer ["Express Routing Layer"]
        R_Listing["/listings (Listing CRUD, Search, Lazy Loading)"]
        R_RoomShare["/room-shares (Matching, Chat, Split Pay)"]
        R_Itinerary["/itineraries (AI Generator, Route Map)"]
        R_Chatbot["/api/chat (RAG Travel Assistant)"]
        R_Booking["/bookings (Checkout, Razorpay Verification)"]
        R_User["/signup, /login, /auth (Auth, OTP, Google OAuth, Wishlist)"]
    end
    SecurityPipeline --> RoutingLayer
    
    subgraph ServiceLayer ["Business Logic & Services"]
        Matcher["Companion Matcher (services/companionMatcher.js)"]
        LocTree["Location Hierarchy (utils/locationHierarchy.js)"]
        GeminiClient["Gemini AI Client (utility/geminiClient.js)"]
        BookingHelper["Pricing & Razorpay Helper (utility/bookingHelpers.js)"]
    end
    RoutingLayer --> ServiceLayer
    
    subgraph ExternalServices ["External Services & Storage"]
        MongoAtlas[("MongoDB Atlas")]
        Cloudinary["Cloudinary CDN"]
        Mapbox["Mapbox Geocoding & Tiles"]
        Razorpay["Razorpay Gateway"]
        Nodemailer["Nodemailer (SMTP / Log Stub)"]
    end
    ServiceLayer --> ExternalServices

    subgraph InternalRAG ["Private RAG Service"]
        RAG["FastAPI /chat and /ingest"]
        VectorSearch["Atlas Vector Search"]
        RAG --> VectorSearch
        RAG --> GeminiAPI["Google Gemini AI"]
    end
    ExpressApp -->|POST /api/chat + service secret| RAG
```

---

## 🔄 Application Flow & Sequence Diagrams

### 1. Solo Room Sharing & Split Payment Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant S1 as Solo Traveler 1 (Initiator)
    participant Server as Wanderlust Server
    participant DB as MongoDB Atlas
    participant S2 as Solo Traveler 2 (Companion)
    participant RZ as Razorpay Gateway

    S1->>Server: POST /room-shares (Select State, City, Category, Dates)
    Server->>DB: Save RoomSharePool (status: "open")
    S2->>Server: GET /room-shares (Filter by State & City)
    Server->>S2: Return Compatible Pools (Compatibility Score calculated)
    S2->>Server: POST /room-shares/:id/join (Request to join pool)
    S1->>Server: POST /room-shares/:id/accept/:userId (Accept co-traveler)
    Note over S1, S2: Both travelers collaborate in Pool Real-Time Chat
    S1->>Server: POST /room-shares/:id/select-stay (Lock agreed property)
    Server->>DB: Status -> "locked" (30-minute reservation lock)
    S1->>RZ: Pay Split Share (e.g. ₹1,500 of ₹3,000)
    RZ-->>Server: Payment Verified
    Server->>DB: S1 status = "paid", Pool status = "partially_booked"
    S2->>RZ: Pay Split Share (e.g. ₹1,500 of ₹3,000)
    RZ-->>Server: Payment Verified
    Server->>DB: S2 status = "paid", Pool status = "confirmed"
    Server->>DB: Generate Confirmed Booking for Property
    Server-->>S1: Booking Confirmed & Receipt Issued
    Server-->>S2: Booking Confirmed & Receipt Issued
```

### 2. AI Multi-Day Itinerary Generation Flow

```mermaid
sequenceDiagram
    autonumber
    participant User as Traveler
    participant Server as core-app
    participant Planner as AI Planner Service
    participant Gemini as Google Gemini AI
    participant Map as Mapbox SDK
    participant DB as MongoDB Atlas

    User->>Server: POST /itineraries/generate (Destination, Days, Count Mode, Interests)
    Server->>Planner: Authenticated POST /plan
    par Specialist recommendations
        Planner->>Gemini: Attractions and activities
    and
        Planner->>Gemini: Food recommendations
    and
        Planner->>Gemini: Shopping ideas
    and
        Planner->>Gemini: Photography opportunities
    end
    Planner->>Map: Geocode suggested stop names when configured
    Planner-->>Server: Structured day plan with warnings
    Server->>DB: Validate and persist itinerary
    Server-->>User: Render saved suggestions and available map markers
```

### 3. RAG Chat Flow

```mermaid
sequenceDiagram
    autonumber
    participant User as Traveler
    participant Browser as Chat UI
    participant Core as core-app
    participant RAG as Private RAG Service
    participant Atlas as MongoDB Atlas Vector Search
    participant Gemini as Google Gemini

    User->>Browser: Ask a question
    Browser->>Core: POST /api/chat (session + CSRF token)
    Core->>Core: Validate input and apply rate limit
    Core->>RAG: POST /chat (X-Service-Secret)
    RAG->>RAG: Embed question (384 dimensions)
    RAG->>Atlas: Retrieve relevant PDF chunks
    Atlas-->>RAG: Chunks with source and page metadata
    alt Relevant chunks found
        RAG->>Gemini: Answer using retrieved context only
        Gemini-->>RAG: Grounded answer
    else No relevant chunks found
        RAG-->>Core: Not-found-in-guides answer + no sources
    end
    RAG-->>Core: Answer + source references
    Core-->>Browser: JSON response
    Browser-->>User: Display answer and citations
```

### 4. Account Signup and Verification

```mermaid
sequenceDiagram
    autonumber
    participant User as New traveler
    participant Core as core-app
    participant Passport as Passport Local Mongoose
    participant Mongo as MongoDB Atlas
    participant Email as SMTP or development log

    User->>Core: POST /signup (username, email, password)
    Core->>Passport: Register account
    Passport->>Mongo: Save user with password hash
    Core->>Core: Generate OTP; store bcrypt hash and 10-minute expiry
    Core->>Email: Send verification code
    Core-->>User: Redirect to /login/otp/verify
    User->>Core: Submit email and OTP
    Core->>Mongo: Verify OTP expiry/hash; mark email verified
    Core-->>User: Establish Passport session
```

---

## 🗄️ Database Design

Six Mongoose models form the application schema:

```
User
 ├── owns                  → Listing.owner
 ├── writes                → Review.author
 ├── books                 → Booking.guest
 ├── initiates/joins       → RoomSharePool.participants
 └── generates             → Itinerary.user

Listing
 ├── belongs to            → User (owner)
 ├── has many              → Review (embedded ref array)
 ├── has many              → Booking
 └── featured in           → RoomSharePool.listing

RoomSharePool
 ├── initiated by          → User (initiator)
 ├── references stay       → Listing
 ├── participants          → Array of { user, joinStatus, paymentStatus, amountDue }
 └── messages              → Array of { sender, message, sentAt }

Itinerary
 ├── generated by          → User
 └── contains              → Days array (stops, coordinates, estimatedCost)

Booking
 ├── references stay       → Listing
 ├── guest account         → User
 └── split pool reference  → RoomSharePool (optional for group bookings)

Review
 ├── written by            → User (author)
 └── reviewed stay         → Listing
```

---

## 🔌 API / Routes

### Listings (`/listings`)
| Method | Route | Description | Access Control |
|---|---|---|---|
| `GET` | `/listings` | List stays with search, category filters, and lazy load JSON pagination | Public |
| `POST` | `/listings` | Create a new property with Cloudinary image and Mapbox geocoding | `isLoggedIn`, `isEmailVerified` |
| `GET` | `/listings/new` | Form to create a property | `isLoggedIn`, `isEmailVerified` |
| `GET` | `/listings/:id` | View property details, availability calendar, and reviews | Public |
| `PUT` | `/listings/:id` | Update property details | `isLoggedIn`, `isOwner` |
| `DELETE` | `/listings/:id` | Delete listing and cascade delete its reviews | `isLoggedIn`, `isOwner` |
| `POST` | `/listings/:id/wishlist`| Toggle stay in user's saved wishlist | `isLoggedIn` |

### Solo Room Shares (`/room-shares`)
| Method | Route | Description | Access Control |
|---|---|---|---|
| `GET` | `/room-shares` | Explore room share requests with State & City filters and match scores | Public |
| `POST` | `/room-shares` | Post a solo room share request | `isLoggedIn` |
| `GET` | `/room-shares/:id` | View pool details, compatibility scorecard, and live chat | Public / Participant |
| `POST` | `/room-shares/:id/join` | Request to join an open pool | `isLoggedIn` |
| `POST` | `/room-shares/:id/chat` | Send a message in the pool live chat | Pool Participant |
| `POST` | `/room-shares/:id/select-stay` | Pick the agreed property for split booking | Pool Initiator |
| `GET` | `/room-shares/:id/checkout` | Render personal split payment Razorpay checkout | Accepted Pool Member |
| `POST` | `/room-shares/:id/verify-payment` | Verify Razorpay HMAC signature for member's split | Accepted Pool Member |
| `POST` | `/room-shares/:id/cancel` | Cancel pool request or refund partially paid shares | Pool Participant |

### AI Travel Planner & Chatbot (`/itineraries`, `/api/chat`)
| Method | Route | Description | Access Control |
|---|---|---|---|
| `GET` | `/itineraries` | View user's saved AI itineraries | `isLoggedIn` |
| `GET` | `/itineraries/new` | Interactive form to generate customized multi-day travel plans | `isLoggedIn` |
| `POST` | `/itineraries/generate` | Generate and save multi-agent itinerary suggestions | `isLoggedIn` |
| `GET` | `/itineraries/:id` | View day-by-day plan with interactive route map | `isLoggedIn` |
| `POST` | `/api/chat` | Forward a validated chat turn to the private RAG service | Public (rate-limited; CSRF-protected) |

### Authentication (`/signup`, `/login`, `/auth`)
| Method | Route | Description | Access Control |
|---|---|---|---|
| `GET`, `POST` | `/signup` | Register a local account and send an email-verification OTP | Public; rate-limited |
| `GET`, `POST` | `/login` | Authenticate with username and password | Public; rate-limited |
| `GET`, `POST` | `/login/otp/request` | Request a passwordless email OTP | Public; rate-limited by IP and email |
| `GET`, `POST` | `/login/otp/verify` | Verify signup email or sign in with OTP | Public; rate-limited by IP and email |
| `GET` | `/auth/google` | Begin Google OAuth sign-in | Public |
| `GET` | `/auth/google/callback` | Complete Google OAuth sign-in or account linking | OAuth callback |
| `GET` | `/forgot-password` | Request a password-reset email | Public; rate-limited |
| `GET`, `POST` | `/reset-password/:token` | Validate a reset token and set a new password | Public; rate-limited |
| `GET` | `/guest-login` | Start the demo guest session | Public |
| `GET` | `/logout` | End the current Passport session | Signed-in session |

### Bookings & Checkout (`/bookings`)
| Method | Route | Description | Access Control |
|---|---|---|---|
| `POST` | `/listings/:id/bookings` | Create a booking reservation with date overlap validation | `isLoggedIn` |
| `GET` | `/listings/:id/bookings/booked-dates` | Return booked date ranges (JSON for calendar disabling) | Public |
| `GET` | `/bookings` | Guest dashboard for personal bookings | `isLoggedIn` |
| `GET` | `/bookings/:id/checkout` | Razorpay payment checkout page | `isLoggedIn`, `isBookingGuest` |
| `POST` | `/bookings/:id/verify-payment` | Verify Razorpay HMAC-SHA256 signature and confirm stay | `isLoggedIn`, `isBookingGuest` |
| `PATCH`| `/bookings/:id/cancel` | Cancel booking with automated tier-based refund calculation | `isLoggedIn`, `isBookingGuestOrOwner` |
| `GET` | `/bookings/:id/receipt` | View or print formal booking receipt / tax invoice | `isLoggedIn`, `isBookingGuestOrOwner` |

---

## 📁 Project Structure

```text
.
├── services/
│   ├── core-app/                 # Express, EJS, Passport and Mongo-backed sessions
│   │   ├── config/               # Passport, session, CSRF, DB and email setup
│   │   ├── controllers/          # Auth, chat, booking, listing and other logic
│   │   ├── routes/               # HTTP routes including chat and authentication
│   │   ├── services/ragClient.js # Internal authenticated RAG client
│   │   ├── public/js/            # Browser chatbot and app scripts
│   │   ├── views/users/          # Signup, login, OTP and password forms
│   │   ├── tests/                # Core app tests including auth and chat
│   │   └── app.js
│   ├── rag-service/              # FastAPI PDF ingestion and grounded chat
│   │   ├── app/                  # Embeddings, ingestion, retrieval and Gemini
│   │   ├── documents/             # Source PDFs for the travel assistant
│   │   ├── tests/
│   │   └── main.py
│   └── ai-planner-service/       # FastAPI itinerary generation service
├── shared/contracts/             # JSON request and response contracts
├── docs/                         # Service and API documentation
├── .env.example                  # Shared local development configuration
├── ARCHITECTURE.md
└── Readme.md
```

---

## ⚙️ Installation & Setup

### 1. Clone the repository

```bash
git clone https://github.com/Swarajbabu/RAG-powered-travel-booking-assistant.git
cd RAG-powered-travel-booking-assistant
```

### 2. Configure the shared environment

Copy `.env.example` to `.env` in the repository root and fill in the credentials required by `core-app`. To configure the RAG walkthrough, follow the [RAG Chatbot & Authentication Walkthrough](#-rag-chatbot--authentication-walkthrough). The core app loads this root `.env` file even when it is started from `services/core-app`.

### 3. Install core-app dependencies

```powershell
Set-Location services\core-app
npm ci
```

---

## 🔐 Environment Variables

| Variable | Required | Description |
|---|---|---|
| `SECRET`, `MONGODB_ATLAS` | Required | Session/CSRF secret and MongoDB Atlas connection string |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Required | Image storage configuration |
| `MAP_TOKEN` | Required | Mapbox token |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Required | Razorpay credentials |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Required at startup | Google OAuth client and callback URI |
| `PORT` | Optional | Core app port (default: `8080`) |
| `COOKIE_SECURE` | Optional | Force secure cookies with `true` or `false`; production defaults to secure |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Optional | SMTP for OTP and password-reset emails; without credentials, messages are written to the app log |
| `GEMINI_API_KEY` | Required for AI services | Gemini API key, used by the RAG service and planner |
| `RAG_SERVICE_URL` | Required for chat | Internal RAG service URL (default in `.env.example`: `http://localhost:8000`) |
| `RAG_SERVICE_SECRET` | Required for chat | Shared secret; must match the value configured for the RAG service |
| `RAG_CHAT_ENABLED` | Optional | Set to `false` to disable the web chat |
| `RAG_REQUEST_TIMEOUT_MS` | Optional | Core-to-RAG timeout in milliseconds (default: `10000`) |
| `GEMINI_MODEL`, `EMBEDDING_MODEL`, `ATLAS_VECTOR_INDEX` | Optional | RAG generation model, embedding model and Atlas vector index; defaults are set by the service |

---

## ▶️ Running Locally

### Start Server
```powershell
Set-Location services\core-app
npm start
```
The core app listens on `http://localhost:8080` unless `PORT` is set. Start the Python RAG service separately as described in the [RAG walkthrough](#-rag-chatbot--authentication-walkthrough).

---

## 🧪 Testing

The core app uses Jest, Supertest, and `mongodb-memory-server` for tests:

```powershell
Set-Location services\core-app
npm test
```

### Test Coverage Summary:
- **`tests/roomShares.test.js`**: Pool creation, companion matching score calculations, State/City hierarchy, live group chat, 50/50 split payments, and cancellation flows.
- **`tests/listings.test.js`**: CRUD operations, owner-only authorization, text search, and JSON pagination API (`/listings?format=json`).
- **`tests/bookings.test.js`**: Double-booking date overlap rejection, server-side tax pricing (18% GST), and HMAC-SHA256 signature verification.
- **`tests/itineraries.test.js`**: Gemini AI prompt handling, structured day-by-day plan storage, and route coordinate saving.
- **`tests/chat.test.js`**: Chat input validation, service-secret forwarding, and controlled handling of RAG outages.
- **`tests/reviews.test.js`**: Verified-stay review gating (preventing non-guests or future checkouts from posting reviews).
- **`tests/auth.test.js`**: Local signup, password hashing, Google OAuth, 6-digit OTP verification, and rate limiting.

The RAG service's Python tests can be run with `pytest` from `services/rag-service`. The core-app chat tests mock the Python service; end-to-end testing also requires a configured Atlas vector index, ingested PDFs, and Gemini API access.

---

## 🔒 Security & Performance

- **Double-Submit CSRF Protection:** All state-modifying requests (`POST`, `PUT`, `PATCH`, `DELETE`) require a cryptographically verified CSRF token via `csrf-csrf`.
- **Shared Session Client:** `connect-mongo` reuses the Mongoose database connection client directly (`MongoStore.create({ clientPromise })`), eliminating redundant connections and preventing Windows DNS SRV lookup timeouts.
- **Content Security Policy (CSP):** Strict Helmet headers restrict scripts, styles, and image connections exclusively to trusted origins (Mapbox, Cloudinary, Razorpay, Google Fonts).
- **Server-Side Trust Model:** Price computations, booking date checks, authorization rights, and payment confirmation hashes are executed entirely server-side — client payloads are never trusted.
- **Infinite Scroll Optimization:** Replaces heavy pagination with lazy loaded batches, reducing DOM memory footprint and network payload sizes.

---

## 👤 Author

**Swaraj Babu**

[![GitHub](https://img.shields.io/badge/GitHub-Swarajbabu-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/Swarajbabu)
[![Portfolio](https://img.shields.io/badge/Portfolio-swarajvecha.in-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://swarajvecha.in)

---

## 📄 License

This project is developed as a major academic and engineering project. All rights reserved.
