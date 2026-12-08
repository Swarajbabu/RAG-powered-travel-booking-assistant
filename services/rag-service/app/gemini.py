"""Gemini HTTP client for grounded RAG answer generation."""

import re
from threading import Lock
from typing import Any
from urllib.parse import quote

import httpx

from .prompts import SYSTEM_INSTRUCTION, build_grounded_prompt


_http_client: httpx.Client | None = None
_client_lock = Lock()


def _get_http_client(timeout_ms: int) -> httpx.Client:
    global _http_client
    with _client_lock:
        if _http_client is None:
            _http_client = httpx.Client(timeout=max(1.0, timeout_ms / 1000))
        return _http_client


def close_gemini_client() -> None:
    global _http_client
    with _client_lock:
        if _http_client is not None:
            _http_client.close()
            _http_client = None


def generate_grounded_answer(
    question: str,
    chunks: list[dict],
    api_key: str,
    model: str,
    timeout_ms: int = 30000,
    live_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
) -> str:
    if not chunks and not live_context:
        return "I could not find reliable information about that in the Wanderlust documents."

    prompt = build_grounded_prompt(
        question=question,
        chunks=chunks,
        live_context=live_context,
        history=history,
    )

    primary_model = str(model or "").strip()
    fallback_models = [
        m for m in (
            primary_model,
            "gemini-3.5-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-flash-latest",
            "gemini-3.5-flash",
            "gemini-2.5-flash",
        )
        if m
    ]
    # Deduplicate while preserving order
    candidate_models = list(dict.fromkeys(fallback_models))

    payload = {
        "system_instruction": {
            "parts": [{"text": SYSTEM_INSTRUCTION}]
        },
        "contents": [{
            "role": "user",
            "parts": [{"text": prompt}],
        }],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 2048,
        },
    }

    client = _get_http_client(timeout_ms)
    per_attempt_timeout = min(12.0, max(1.0, timeout_ms / 1000))
    response = None
    for candidate_model in candidate_models:
        encoded_model = quote(candidate_model, safe="")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{encoded_model}:generateContent"
        try:
            response = client.post(
                url,
                headers={"x-goog-api-key": api_key},
                json=payload,
                timeout=per_attempt_timeout,
            )
        except httpx.TimeoutException:
            response = None
            continue
        if response.status_code in {404, 429, 503}:
            continue
        break

    if response is None or response.status_code >= 400:
        raise RuntimeError("Gemini returned an unavailable or invalid response")

    payload = response.json()
    candidates = payload.get("candidates")
    first_candidate = candidates[0] if isinstance(candidates, list) and candidates and isinstance(candidates[0], dict) else {}
    parts = first_candidate.get("content", {}).get("parts", [])
    text = "\n".join(
        part.get("text", "")
        for part in parts
        if isinstance(part, dict) and part.get("text") and not part.get("thought")
    ).strip()
    if not text:
        raise RuntimeError("Gemini returned an empty answer")

    answer = text.strip()
    answer = re.sub(r"\s*\(?Source:\s*[^)]+\)\s*", "", answer, flags=re.IGNORECASE)
    answer = re.sub(r"\s*\(?\d{1,3}\.\s+[\w-]+\.pdf,?\s+(?:page|p\.?)\s+\d+\)?", "", answer, flags=re.IGNORECASE)
    answer = re.sub(r"\n{3,}", "\n\n", answer).strip()
    return answer
