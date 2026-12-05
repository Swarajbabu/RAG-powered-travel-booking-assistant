# Wanderlust System Architecture

This document provides a visual overview of the **Wanderlust** platform, focusing on how the **Core App**, **RAG Service**, and **Multi-Agent AI Planner** work together.

---

## 1. High-Level System Overview

Wanderlust is split into three focused services connected over authenticated HTTP (`x-service-secret`) and shared JSON contracts (`shared/contracts/`).

```mermaid
flowchart LR
    User["User Browser"] --> Core["Core App (Node.js + Express)"]

    subgraph Services["Backend Microservices"]
        Core -->|"POST /chat, /ingest"| RAG["RAG Service (FastAPI)"]
        Core -->|"POST /plan + progress callbacks"| Planner["AI Planner Service (FastAPI)"]
    end

    subgraph DataAndAI["Databases & External Providers"]
        RAG -->|"Vector Search + Metadata"| Mongo["MongoDB Atlas (Vector Index)"]
        RAG -->|"Grounded Answers"| Gemini["Google Gemini API"]
        Planner -->|"Structured Agent Calls"| Groq["Groq LLM API"]
        Planner -->|"Geocoding & Route Times"| Mapbox["Mapbox API"]
        Planner -->|"Verified Place Photos"| Photos["Wikimedia Commons & Photo Providers"]
    end
```

---

## 2. RAG System Architecture & Data Flow

The **RAG Service** (`services/rag-service/`) answers user and admin questions using two sources of truth:
1. **Indexed PDF Knowledge Base** stored in MongoDB Atlas Vector Search.
2. **Live Platform Context** (`liveContext`) passed from Core App (stays, room shares, car pools, bookings, and admin metrics).

```mermaid
flowchart TB
    subgraph Ingestion["Document Ingestion Flow (POST /ingest)"]
        PDF["Uploaded PDF (<= 25 MB)"] --> ValidatePDF["Validate PDF Header & Size"]
        ValidatePDF --> ChunkEmbed["Extract Pages & Generate Embeddings"]
        ChunkEmbed --> StoreVec["Store Chunks + Vectors in MongoDB Atlas"]
    end

    subgraph Query["Live Chat Flow (POST /chat)"]
        Q["User Question + History + Audience"] --> EmbedQ["Generate Query Embedding"]
        Live["Live Platform Context (Optional)"] --> Combine["Combine Retrieved Chunks + Live Data"]
        EmbedQ --> VecSearch["MongoDB Atlas Vector Search (Top-K Chunks)"]
        VecSearch --> Combine
        Combine --> Guard{"Any Chunks or Live Data?"}
        Guard -->|"No"| Fallback["Return Safe Not-Found Message"]
        Guard -->|"Yes"| Gen["Gemini API (Grounded Answer Generation)"]
        Gen --> Resp["Answer + Cited Sources (PDFs & Live Data)"]
    end
```

---

## 3. AI Planner Multi-Agent Architecture

The **AI Planner** (`services/ai-planner-service/`) uses a stateful central orchestrator (`app/orchestrator.py`) that coordinates specialized agents in `app/agents/`. Each agent has a single, clear responsibility.

```mermaid
flowchart TD
    Req["Trip Request (Destination, Days, Pace, Interests, Budget)"] --> Orch["Central Orchestrator (orchestrator.py)"]

    Orch --> A1["1. Requirement Agent (requirement_agent.py)"]
    A1 -->|"TravelProfile + Day Targets"| ParallelInit

    subgraph ParallelInit["2. Parallel Discovery & Meals"]
        A2["Destination Discovery Agent (discovery_agent.py)"]
        A3["Meals Recommendation Agent (meals_agent.py)"]
    end

    ParallelInit -->|"Candidate Places + Daily Meals"| A4["3. Selection & Clustering Agent (selection_agent.py)"]
    A4 -->|"Ranked & Spatially Clustered Stops"| A5["4. Place Research Worker Pool (place_research_agent.py)"]
    A5 -->|"Parallel Per-Place Details, Foods, Photos, Shopping"| A6["5. Route & Schedule Agent (route_schedule_agent.py)"]
    A6 -->|"Mapbox Routes + Timed Day Plans"| A7["6. Image Research Agent (image_agent.py)"]
    A7 -->|"Unique Verified Photos"| A8["7. Dedupe & Validation Agent (dedupe_validation_agent.py)"]

    A8 -->|"Duplicates or Incomplete Tasks?"| Check{"Needs Correction?"}
    Check -->|"Yes (Backtrack Loop)"| A5
    Check -->|"Yes (Replace Stop)"| A2
    Check -->|"No (Passed)"| Out["Final Validated Itinerary + Agent Trace"]
```

### Agent Responsibilities Summary

| Agent Module | Responsibility |
| :--- | :--- |
| `requirement_agent.py` | Validates form inputs into `TravelProfile` and flags schedule conflicts. |
| `discovery_agent.py` | Discovers diverse attractions via LLM, geocodes via Mapbox, and deduplicates candidates. |
| `meals_agent.py` | Plans distinct daily `breakfast`, `lunch`, and `dinner` ideas per day. |
| `selection_agent.py` | Scores candidates by interests/budget/proximity and clusters stops per day. |
| `place_research_agent.py` | Runs a bounded async worker pool to research each selected stop independently. |
| `route_schedule_agent.py` | Computes Mapbox travel estimates and builds timed daily stop schedules and costs. |
| `image_agent.py` | Resolves unique, non-duplicated photos for stops, recommendations, and meals. |
| `dedupe_validation_agent.py` | Detects global duplicates/incomplete tasks, triggers self-correction, and validates output. |

---

## 4. End-to-End Request & Progress Sequence

```mermaid
sequenceDiagram
    actor User
    participant Core as Core App (Node.js)
    participant Planner as AI Planner Orchestrator
    participant Agents as Specialized Agents
    participant RAG as RAG Service

    User->>Core: Submit Trip Planner Form
    Core->>Planner: POST /plan (with callback URL)
    Planner->>Agents: 1. Validate Requirements
    Planner-->>Core: Progress Update (5%)
    Planner->>Agents: 2. Discover Places & Meals (Parallel)
    Planner->>Agents: 3. Select & Cluster Stops
    Planner-->>Core: Progress Update (16%)
    Planner->>Agents: 4. Run Place Research Worker Pool
    Planner-->>Core: Progress Update (44%)
    Planner->>Agents: 5. Compute Routes & 6. Resolve Images
    Planner->>Agents: 7. Deduplicate & Final Validation
    Planner-->>Core: Final Itinerary JSON (100%)
    Core-->>User: Display Interactive Day-by-Day Plan

    User->>Core: Ask Travel/Booking Question
    Core->>RAG: POST /chat (Question + Live Context)
    RAG-->>Core: Grounded Answer + Sources
    Core-->>User: Display Chat Response
```

---

## 5. Folder Structure Overview

```text
services/
├── core-app/                          # Node.js / Express MERN application (Auth, Bookings, UI, Proxies)
│   └── services/
│       ├── plannerClient.js           # Authenticated client + progress callback handler for AI Planner
│       └── ragClient.js               # Authenticated client + liveContext builder for RAG Service
│
├── rag-service/                       # FastAPI RAG microservice
│   ├── main.py                        # FastAPI routes (/health, /ready, /ingest, /chat) & auth guard
│   └── app/
│       ├── config.py                  # Environment variables & model/index settings
│       ├── prompts.py                 # System instructions & grounded prompt builder
│       ├── embeddings.py              # Sentence-transformer embedding loader & encoder
│       ├── retrieval.py               # MongoDB Atlas Vector Search & audience filtering
│       ├── ingestion.py               # PDF text extraction, chunking, hashing & bulk upsert
│       ├── gemini.py                  # Gemini HTTP client for grounded generation
│       ├── mongo.py                   # MongoDB Atlas client & index compatibility helpers
│       └── services/
│           └── chat_service.py        # Hybrid RAG chat workflow (vector + liveContext + citations)
│
└── ai-planner-service/                # FastAPI Multi-Agent AI Planner microservice
    ├── main.py                        # FastAPI routes (/health, /plan) & auth guard
    └── app/
        ├── config.py                  # Environment variables (Groq, Mapbox, service secret)
        ├── state.py                   # Shared orchestrator state, checkpoints, & task models
        ├── orchestrator.py            # Stateful central workflow coordinating all agents
        ├── planner.py                 # LLM structured-output client, Mapbox routing & stop scheduler
        ├── media.py                   # Wikimedia Commons & photo lookup tools
        ├── dedupe_and_validate.py     # Global duplicate detection & final quality checks
        ├── prompts/
        │   └── agent_prompts.py       # Centralized system prompts for Discovery, Meals & Research
        └── agents/
            ├── schemas.py             # Shared Pydantic I/O schemas for agent responses
            ├── requirement_agent.py   # Validates user trip input into TravelProfile
            ├── discovery_agent.py     # Discovers & geocodes candidate attractions
            ├── meals_agent.py         # Generates & organizes daily meal suggestions
            ├── selection_agent.py     # Scores & spatially clusters stops per day
            ├── place_research_agent.py# Bounded async worker pool for per-place deep research
            ├── route_schedule_agent.py# Computes Mapbox routes & materializes daily schedules
            ├── image_agent.py         # Resolves unique verified photos across all cards
            └── dedupe_validation_agent.py # Backward/forward self-correction & final validation
```

