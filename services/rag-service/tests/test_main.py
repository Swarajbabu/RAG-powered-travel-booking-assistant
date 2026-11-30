import anyio
import httpx
import pytest
from fastapi import HTTPException

import main


async def post_chat(headers):
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post(
            "/chat",
            headers=headers,
            json={"question": "Where should I go?", "sessionId": "test-session"},
        )


def test_health_returns_contract_shape():
    assert main.health() == {"status": "ok"}


def test_service_secret_is_required(monkeypatch):
    monkeypatch.setattr(main, "RAG_SERVICE_SECRET", "test-secret")

    with pytest.raises(HTTPException) as error:
        main.verify_service_secret(None)
    assert error.value.status_code == 401

    with pytest.raises(HTTPException) as error:
        main.verify_service_secret("wrong-secret")
    assert error.value.status_code == 401

    assert main.verify_service_secret("test-secret") is None


def test_chat_endpoint_requires_service_header_and_returns_contract(monkeypatch):
    monkeypatch.setattr(main, "RAG_SERVICE_SECRET", "test-secret")
    monkeypatch.setattr(main, "generate_embedding", lambda question: [0.1] * 384)
    monkeypatch.setattr(main, "get_collection", lambda: object())
    monkeypatch.setattr(main, "retrieve_chunks", lambda *args, **kwargs: [])

    unauthorized = anyio.run(post_chat, {})
    assert unauthorized.status_code == 401

    response = anyio.run(post_chat, {"X-Service-Secret": "test-secret"})
    assert response.status_code == 200
    assert response.json() == {
        "answer": "I could not find reliable information about that in the Wanderlust documents.",
        "sources": [],
    }
