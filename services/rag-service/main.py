import asyncio
import hmac
import json
import logging
import time
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Lock
from typing import Any, Literal

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from pydantic import BaseModel, ConfigDict, Field

try:
    from .app.config import (
        ATLAS_VECTOR_INDEX,
        EMBEDDING_DIMENSIONS,
        EMBEDDING_MODEL,
        GEMINI_API_KEY,
        GEMINI_MODEL,
        MONGODB_ATLAS,
        RAG_SERVICE_SECRET,
        RETRIEVAL_COUNT,
    )
    from .app.embeddings import generate_embedding, get_embedding_model
    from .app.gemini import close_gemini_client, generate_grounded_answer
    from .app.ingestion import ingest_pdf_directory
    from .app.mongo import connect_to_collection, incompatible_embedding_filter
    from .app.retrieval import retrieve_chunks
    from .app.services import execute_rag_chat, has_live_data
except ImportError:
    from app.config import (
        ATLAS_VECTOR_INDEX,
        EMBEDDING_DIMENSIONS,
        EMBEDDING_MODEL,
        GEMINI_API_KEY,
        GEMINI_MODEL,
        MONGODB_ATLAS,
        RAG_SERVICE_SECRET,
        RETRIEVAL_COUNT,
    )
    from app.embeddings import generate_embedding, get_embedding_model
    from app.gemini import close_gemini_client, generate_grounded_answer
    from app.ingestion import ingest_pdf_directory
    from app.mongo import connect_to_collection, incompatible_embedding_filter
    from app.retrieval import retrieve_chunks
    from app.services import execute_rag_chat, has_live_data


logger = logging.getLogger(__name__)
_mongo_client = None
_rag_collection = None
_collection_lock = Lock()
_ready_cache_until = 0.0
_ready_cache_lock = Lock()
MAX_INGEST_FILE_BYTES = 25 * 1024 * 1024
MAX_LIVE_CONTEXT_BYTES = 32768
READY_CACHE_TTL_SECONDS = 5.0


@asynccontextmanager
async def lifespan(_app):
    global _mongo_client, _rag_collection
    try:
        await asyncio.to_thread(get_embedding_model)
        yield
    finally:
        with _collection_lock:
            if _mongo_client is not None:
                _mongo_client.close()
                _mongo_client = None
                _rag_collection = None
        close_gemini_client()


app = FastAPI(title="Wanderlust RAG Service", version="0.2.0", lifespan=lifespan)


class ChatHistoryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=2000)
    sessionId: str = Field(min_length=1, max_length=128)
    history: list[ChatHistoryItem] = Field(default_factory=list, max_length=4)
    pageContext: str = Field(default="", max_length=500)
    language: Literal["en"] = "en"
    audience: Literal["public", "admin"] = "public"
    liveContext: dict[str, Any] | None = None


class ChatSource(BaseModel):
    title: str
    page: int | None = None


class ChatResponse(BaseModel):
    answer: str
    sources: list[ChatSource]


def get_collection():
    global _mongo_client, _rag_collection
    with _collection_lock:
        if _rag_collection is None:
            if not MONGODB_ATLAS:
                raise RuntimeError("MONGODB_ATLAS is not configured")
            _mongo_client, _rag_collection = connect_to_collection(MONGODB_ATLAS)
        return _rag_collection


def verify_service_secret(x_service_secret: str | None) -> None:
    if (
        not RAG_SERVICE_SECRET
        or not isinstance(x_service_secret, str)
        or not hmac.compare_digest(x_service_secret, RAG_SERVICE_SECRET)
    ):
        raise HTTPException(status_code=401, detail="Invalid service secret")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def readiness():
    global _ready_cache_until
    now = time.monotonic()
    with _ready_cache_lock:
        if now < _ready_cache_until:
            return {"status": "ready"}
    try:
        if not GEMINI_API_KEY or not RAG_SERVICE_SECRET:
            raise RuntimeError("RAG credentials are not configured")
        if get_embedding_model().get_sentence_embedding_dimension() != EMBEDDING_DIMENSIONS:
            raise RuntimeError("Unexpected embedding dimensions")
        collection = get_collection()
        index = next(collection.list_search_indexes(ATLAS_VECTOR_INDEX), None)
        fields = (index or {}).get("latestDefinition", {}).get("fields", [])
        if not (index and index.get("queryable") and any(
            field.get("type") == "vector"
            and field.get("path") == "embedding"
            and field.get("numDimensions") == EMBEDDING_DIMENSIONS
            for field in fields
        )):
            raise RuntimeError("Vector index is unavailable or incompatible")
        if not collection.find_one({"embeddingModel": EMBEDDING_MODEL, "embeddingDimensions": EMBEDDING_DIMENSIONS}, {"_id": 1}):
            raise RuntimeError("No compatible documents are indexed")
        if collection.find_one(incompatible_embedding_filter(EMBEDDING_MODEL, EMBEDDING_DIMENSIONS), {"_id": 1}):
            raise RuntimeError("Incompatible embedding metadata exists")
    except Exception as error:
        logger.warning("RAG readiness check failed (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="RAG service is not ready") from None
    with _ready_cache_lock:
        _ready_cache_until = time.monotonic() + READY_CACHE_TTL_SECONDS
    return {"status": "ready"}


@app.post("/ingest")
def ingest_pdf(
    file: UploadFile = File(...),
    x_service_secret: str | None = Header(default=None),
):
    verify_service_secret(x_service_secret)

    filename = Path(file.filename or "").name
    if not filename or Path(filename).suffix.lower() != ".pdf":
        raise HTTPException(status_code=400, detail="Upload a PDF file")

    try:
        with tempfile.TemporaryDirectory() as temporary_directory:
            pdf_path = Path(temporary_directory) / filename
            total_bytes = 0
            with pdf_path.open("wb") as destination:
                while chunk := file.file.read(1024 * 1024):
                    total_bytes += len(chunk)
                    if total_bytes > MAX_INGEST_FILE_BYTES:
                        raise HTTPException(status_code=413, detail="PDF must be 25 MB or smaller")
                    destination.write(chunk)

            with pdf_path.open("rb") as uploaded_pdf:
                if not uploaded_pdf.read(5).startswith(b"%PDF-"):
                    raise HTTPException(status_code=400, detail="Upload a valid PDF file")

            documents = ingest_pdf_directory(
                documents_dir=pdf_path.parent,
                collection=get_collection(),
                model=get_embedding_model(),
                embedding_model=EMBEDDING_MODEL,
            )
    except HTTPException:
        raise
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except Exception as error:
        logger.warning("RAG ingestion failed (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="RAG ingestion failed") from None

    return {"status": "ok", "documents": documents}


@app.post("/chat", response_model=ChatResponse)
def chat(
    request: ChatRequest,
    x_service_secret: str | None = Header(default=None),
):
    verify_service_secret(x_service_secret)

    question = request.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question is required")

    if request.liveContext is not None:
        if len(json.dumps(request.liveContext, ensure_ascii=False)) > MAX_LIVE_CONTEXT_BYTES:
            raise HTTPException(status_code=413, detail="Live context payload is too large")

    try:
        answer, raw_sources = execute_rag_chat(
            question=question,
            history=[turn.model_dump() for turn in request.history],
            audience=request.audience,
            live_context=request.liveContext,
            embedding_dimensions=EMBEDDING_DIMENSIONS,
            retrieval_count=RETRIEVAL_COUNT,
            atlas_vector_index=ATLAS_VECTOR_INDEX,
            embedding_model=EMBEDDING_MODEL,
            gemini_api_key=GEMINI_API_KEY,
            gemini_model=GEMINI_MODEL,
            generate_embedding_fn=generate_embedding,
            get_collection_fn=get_collection,
            retrieve_chunks_fn=retrieve_chunks,
            generate_grounded_answer_fn=generate_grounded_answer,
        )
        return ChatResponse(
            answer=answer,
            sources=[ChatSource(**src) for src in raw_sources],
        )
    except HTTPException:
        raise
    except Exception as error:
        logger.warning("RAG request failed (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="RAG service is temporarily unavailable") from None
