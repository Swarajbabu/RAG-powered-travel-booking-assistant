from typing import Any


MIN_RELEVANCE_SCORE = 0.55


def retrieve_chunks(
    collection: Any,
    question_embedding: list[float],
    limit: int = 5,
    index_name: str = "rag_vector_index",
    embedding_model: str | None = None,
) -> list[dict[str, Any]]:
    if limit < 1:
        return []

    fetch_limit = min(limit * 3, 100)
    pipeline = [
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
    if embedding_model:
        pipeline.append({
            "$match": {
                "embeddingModel": embedding_model,
                "embeddingDimensions": len(question_embedding),
            },
        })
    pipeline.append({
            "$project": {
                "_id": 0,
                "documentId": 1,
                "sourceFile": 1,
                "pageNumber": 1,
                "chunkIndex": 1,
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
