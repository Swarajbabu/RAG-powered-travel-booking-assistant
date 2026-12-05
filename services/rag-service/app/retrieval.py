from typing import Any, Literal


MIN_RELEVANCE_SCORE = 0.55
ADMIN_ONLY_SOURCE_PREFIXES = ("11.",)


def _is_admin_only_chunk(result: dict[str, Any]) -> bool:
    if result.get("audience") == "admin":
        return True
    source_file = str(result.get("sourceFile") or "").strip().lower()
    if not source_file:
        return False
    return "admin_guide" in source_file or source_file.startswith(ADMIN_ONLY_SOURCE_PREFIXES)


def retrieve_chunks(
    collection: Any,
    question_embedding: list[float],
    limit: int = 5,
    index_name: str = "rag_vector_index",
    embedding_model: str | None = None,
    audience: Literal["public", "admin"] = "public",
) -> list[dict[str, Any]]:
    if limit < 1:
        return []

    fetch_limit = min(limit * 4, 100)
    pipeline: list[dict[str, Any]] = [
        {
            "$vectorSearch": {
                "index": index_name,
                "path": "embedding",
                "queryVector": question_embedding,
                "numCandidates": max(fetch_limit * 20, 50),
                "limit": fetch_limit,
            }
        },
    ]
    match_filter: dict[str, Any] = {}
    if embedding_model:
        match_filter["embeddingModel"] = embedding_model
        match_filter["embeddingDimensions"] = len(question_embedding)
    if audience != "admin":
        match_filter["audience"] = {"$ne": "admin"}
    if match_filter:
        pipeline.append({"$match": match_filter})

    pipeline.append({
        "$project": {
            "_id": 0,
            "documentId": 1,
            "sourceFile": 1,
            "pageNumber": 1,
            "chunkIndex": 1,
            "audience": 1,
            "text": 1,
            "score": {"$meta": "vectorSearchScore"},
        }
    })

    results = list(collection.aggregate(pipeline))
    relevant = [
        result
        for result in results
        if isinstance(result.get("score"), (int, float))
        and result["score"] >= MIN_RELEVANCE_SCORE
        and (audience == "admin" or not _is_admin_only_chunk(result))
    ]

    deduplicated = []
    seen_text = set()
    for result in relevant:
        normalized = " ".join(str(result.get("text", "")).split()).lower()
        if not normalized or normalized in seen_text:
            continue
        seen_text.add(normalized)
        deduplicated.append(result)
        if len(deduplicated) == limit:
            break

    return deduplicated
