"""Tests for Phase 5 Optional GPU Cloud AI routes in apps/api and workers/ai."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from apps.api.src.main import create_app
from workers.ai.ai_worker.main import app as ai_worker_app


def test_ai_status_unconfigured_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_WORKER_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)

    client = TestClient(create_app())
    res = client.get("/v1/ai/status")
    assert res.status_code == 200
    payload = res.json()
    assert payload["configured"] is False
    assert payload["mode"] == "unconfigured"
    assert payload["capabilities"]["llmDocument"] is False
    assert "AI_WORKER_URL" in payload["hint"]


def test_ai_document_returns_503_when_no_provider_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_WORKER_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)

    client = TestClient(create_app())
    res = client.post(
        "/v1/ai/document",
        json={"text": "Summarize quarterly cashflow figures.", "task": "summarize"},
    )
    assert res.status_code == 503
    assert "Cloud LLM Document Assistant is unconfigured" in res.json()["detail"]


def test_standalone_ai_worker_health_and_graceful_503(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_BASE_URL", raising=False)

    client = TestClient(ai_worker_app)
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    whisper_res = client.post(
        "/ai/v1/whisper",
        files={"file": ("clip.wav", b"RIFF0000WAVEfmt ", "audio/wav")},
        data={"outputFormat": "srt", "language": "auto"},
    )
    assert whisper_res.status_code == 503
    assert "Cloud Whisper AI is not configured" in whisper_res.json()["detail"]

    ocr_res = client.post(
        "/ai/v1/ocr",
        files={"file": ("scan.png", b"\x89PNG\r\n\x1a\n", "image/png")},
        data={"language": "en"},
    )
    assert ocr_res.status_code == 503
    assert "PaddleOCR" in ocr_res.json()["detail"]


def test_ai_document_proxies_to_openai_compatible_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_WORKER_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setenv("OPENAI_BASE_URL", "http://local-llm.test/v1")

    class FakeResponse:
        status_code = 200

        def json(self) -> dict[str, object]:
            return {
                "choices": [{"message": {"content": "Executive summary: revenue increased 24%."}}]
            }

        @property
        def text(self) -> str:
            return "{}"

    class FakeAsyncClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self) -> "FakeAsyncClient":
            return self

        async def __aexit__(self, *args: object) -> None:
            pass

        async def post(self, url: str, **kwargs: object) -> FakeResponse:
            assert url == "http://local-llm.test/v1/chat/completions"
            return FakeResponse()

    import httpx

    monkeypatch.setattr(httpx, "AsyncClient", FakeAsyncClient)

    client = TestClient(create_app())
    status_res = client.get("/v1/ai/status")
    assert status_res.status_code == 200
    assert status_res.json()["configured"] is True

    doc_res = client.post(
        "/v1/ai/document",
        json={"text": "Quarterly sales memo.", "task": "summarize"},
    )
    assert doc_res.status_code == 200
    body = doc_res.json()
    assert body["provider"] == "openai-compatible"
    assert "revenue increased 24%" in body["output"]


def test_cors_origin_regex_allows_vercel_preview_origins(monkeypatch: pytest.MonkeyPatch) -> None:
    from apps.api.src.config import get_settings

    monkeypatch.setenv("CORS_ORIGINS", "https://purna.example.com")
    monkeypatch.setenv("CORS_ORIGIN_REGEX", r"^https://[a-zA-Z0-9-]+\.vercel\.app$")
    get_settings.cache_clear()
    try:
        client = TestClient(create_app())
        res = client.options(
            "/v1/health",
            headers={
                "Origin": "https://purna-preview-123.vercel.app",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert res.status_code == 200
        assert res.headers.get("access-control-allow-origin") == "https://purna-preview-123.vercel.app"
    finally:
        get_settings.cache_clear()
