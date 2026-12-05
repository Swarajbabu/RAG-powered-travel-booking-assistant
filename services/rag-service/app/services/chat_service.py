"""RAG Chat Workflow Service.

Purpose:
    Coordinate the hybrid RAG pipeline: embed question -> vector search in
    MongoDB Atlas -> combine with optional live platform context -> generate a
    grounded Gemini answer -> format deduplicated source citations.
"""

import logging
from typing import Any, Callable, Literal


logger = logging.getLogger(__name__)


def has_live_data(live_context: dict[str, Any] | None) -> bool:
    """Return True when liveContext contains at least one non-empty domain section."""
    if not isinstance(live_context, dict):
        return False
    return any(
        bool(live_context.get(key))
        for key in ("currentListing", "stays", "roomShares", "carPools", "personal", "adminOverview")
    )


def execute_rag_chat(
    *,
    question: str,
    history: list[dict[str, str]],
    audience: Literal["public", "admin"],
    live_context: dict[str, Any] | None,
    embedding_dimensions: int,
    retrieval_count: int,
    atlas_vector_index: str,
    embedding_model: str,
    gemini_api_key: str,
    gemini_model: str,
    generate_embedding_fn: Callable[[str], list[float]],
    get_collection_fn: Callable[[], Any],
    retrieve_chunks_fn: Callable[..., list[dict[str, Any]]],
    generate_grounded_answer_fn: Callable[..., str],
) -> tuple[str, list[dict[str, Any]]]:
    """Run hybrid retrieval + grounded generation and return (answer, sources)."""
    live_available = has_live_data(live_context)

    try:
        question_embedding = generate_embedding_fn(question)
        if len(question_embedding) != embedding_dimensions:
            raise RuntimeError("Embedding dimension mismatch")
        chunks = retrieve_chunks_fn(
            get_collection_fn(),
            question_embedding,
            limit=retrieval_count,
            index_name=atlas_vector_index,
            embedding_model=embedding_model,
            audience=audience,
        )
    except Exception as error:
        logger.warning("RAG vector retrieval failed (%s)", type(error).__name__)
        if not live_available:
            raise
        chunks = []

    if not chunks and not live_available:
        return (
            "I could not find reliable information about that in the Wanderlust documents.",
            [],
        )

    if not gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY is not configured")

    answer = generate_grounded_answer_fn(
        question=question,
        chunks=chunks,
        api_key=gemini_api_key,
        model=gemini_model,
        live_context=live_context if live_available else None,
        history=history,
    )

    sources: list[dict[str, Any]] = []
    if live_available:
        sources.append({"title": "Live Platform Data", "page": None})

    seen: set[tuple[Any, Any]] = set()
    for chunk in chunks:
        source_key = (chunk.get("sourceFile"), chunk.get("pageNumber"))
        if source_key in seen:
            continue
        seen.add(source_key)
        sources.append({
            "title": str(chunk["sourceFile"]),
            "page": int(chunk["pageNumber"]),
        })

    return answer, sources
