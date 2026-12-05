import logging
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from threading import Lock
from typing import Any, Literal

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from pydantic import BaseModel, Field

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
    from .app.gemini import generate_grounded_answer
    from .app.ingestion import ingest_pdf_directory
    from .app.mongo import connect_to_collection, incompatible_embedding_filter
    from .app.retrieval import retrieve_chunks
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
    from app.gemini import generate_grounded_answer
    from app.ingestion import ingest_pdf_directory
    from app.mongo import connect_to_collection, incompatible_embedding_filter
    from app.retrieval import retrieve_chunks


logger = logging.getLogger(__name__)
_mongo_client = None
_rag_collection = None
_collection_lock = Lock()
MAX_INGEST_FILE_BYTES = 25 * 1024 * 1024


@asynccontextmanager
async def lifespan(_app):
    global _mongo_client, _rag_collection
    try:
        get_embedding_model()
        yield
    finally:
        if _mongo_client is not None:
            _mongo_client.close()
            _mongo_client = None
            _rag_collection = None


app = FastAPI(title="Wanderlust RAG Service", version="0.2.0", lifespan=lifespan)


class ChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    sessionId: str = Field(min_length=1, max_length=128)
    history: list[dict[str, str]] = Field(default_factory=list, max_length=4)
    pageContext: str = Field(default="", max_length=500)
    language: Literal["en"] = "en"
    liveContext: dict[str, Any] | None = None


class ChatSource(BaseModel):
    title: str
    page: int | None = None


def has_live_data(live_context: dict[str, Any] | None) -> bool:
    if not isinstance(live_context, dict):
        return False
    return any(
        bool(live_context.get(key))
        for key in ("currentListing", "stays", "roomShares", "carPools", "personal", "adminOverview")
    )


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
    if not RAG_SERVICE_SECRET or x_service_secret != RAG_SERVICE_SECRET:
        raise HTTPException(status_code=401, detail="Invalid service secret")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def readiness():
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

    try:
        live_available = has_live_data(request.liveContext)
        try:
            question_embedding = generate_embedding(question)
            chunks = retrieve_chunks(
                get_collection(),
                question_embedding,
                limit=RETRIEVAL_COUNT,
                index_name=ATLAS_VECTOR_INDEX,
                embedding_model=EMBEDDING_MODEL,
            )
        except Exception as error:
            logger.warning("RAG vector retrieval failed (%s)", type(error).__name__)
            if not live_available:
                raise
            chunks = []

        if not chunks and not live_available:
            return ChatResponse(
                answer="I could not find reliable information about that in the Wanderlust documents.",
                sources=[],
            )

        if not GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY is not configured")

        answer = generate_grounded_answer(
            question=question,
            chunks=chunks,
            api_key=GEMINI_API_KEY,
            model=GEMINI_MODEL,
            live_context=request.liveContext if live_available else None,
            history=request.history,
        )

        sources = []
        if live_available:
            sources.append(ChatSource(title="Live Platform Data", page=None))

        seen = set()
        for chunk in chunks:
            source_key = (chunk.get("sourceFile"), chunk.get("pageNumber"))
            if source_key in seen:
                continue
            seen.add(source_key)
            sources.append(ChatSource(
                title=str(chunk["sourceFile"]),
                page=int(chunk["pageNumber"]),
            ))

        return ChatResponse(
            answer=answer,
            sources=sources,
        )
    except HTTPException:
        raise
    except Exception as error:
        logger.warning("RAG request failed (%s)", type(error).__name__)
        raise HTTPException(status_code=503, detail="RAG service is temporarily unavailable") from None
