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

    monkeypatch.setenv("CORS_ORIGINS", "https://purna-phi.vercel.app,https://purna.example.com")
    monkeypatch.setenv("CORS_ORIGIN_REGEX", r"^https://purna(?:-[a-zA-Z0-9-]+)?-teamxyz-projects\.vercel\.app$")
    get_settings.cache_clear()
    try:
        client = TestClient(create_app())
        allowed_preview = client.options(
            "/v1/health",
            headers={
                "Origin": "https://purna-git-main-teamxyz-projects.vercel.app",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert allowed_preview.status_code == 200
        assert (
            allowed_preview.headers.get("access-control-allow-origin")
            == "https://purna-git-main-teamxyz-projects.vercel.app"
        )

        allowed_prod = client.options(
            "/v1/health",
            headers={
                "Origin": "https://purna-phi.vercel.app",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert allowed_prod.status_code == 200
        assert allowed_prod.headers.get("access-control-allow-origin") == "https://purna-phi.vercel.app"

        for blocked_origin in ("https://evil-app.vercel.app", "https://purna-other-team.vercel.app"):
            blocked = client.options(
                "/v1/health",
                headers={
                    "Origin": blocked_origin,
                    "Access-Control-Request-Method": "GET",
                },
            )
            assert "access-control-allow-origin" not in blocked.headers
    finally:
        get_settings.cache_clear()


def test_ai_status_requires_api_key_when_only_openai_base_url_set(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AI_WORKER_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("OPENAI_BASE_URL", "https://api.openai.com/v1")

    client = TestClient(create_app())
    res = client.get("/v1/ai/status")
    assert res.status_code == 200
    payload = res.json()
    assert payload["configured"] is False
    assert payload["mode"] == "unconfigured"
    assert payload["capabilities"]["whisper"] is False


def test_ai_document_returns_502_on_non_json_and_http_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx
    import apps.api.src.rate_limit as rate_limit_mod
    from apps.api.src.config import get_settings

    monkeypatch.setenv("AI_WORKER_URL", "http://ai-worker.test")
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    class NonJsonResponse:
        status_code = 200
        text = "<html>502 Bad Gateway</html>"

        def json(self) -> dict[str, object]:
            raise ValueError("Expecting value")

    class NonJsonClient:
        def __init__(self, *args: object, **kwargs: object) -> None:
            pass

        async def __aenter__(self) -> "NonJsonClient":
            return self

        async def __aexit__(self, *args: object) -> None:
            pass

        async def post(self, url: str, **kwargs: object) -> NonJsonResponse:
            return NonJsonResponse()

    monkeypatch.setattr(httpx, "AsyncClient", NonJsonClient)
    rate_limit_mod._ai_rate_limiter = rate_limit_mod.SlidingWindowRateLimiter(10, redis_url=None)
    try:
        client = TestClient(create_app())
        res = client.post(
            "/v1/ai/document",
            json={"text": "Summarize quarterly cashflow figures.", "task": "summarize"},
        )
        assert res.status_code == 502

        class FailingClient(NonJsonClient):
            async def post(self, url: str, **kwargs: object) -> NonJsonResponse:
                raise httpx.ConnectError("connection refused")

        monkeypatch.setattr(httpx, "AsyncClient", FailingClient)
        res_err = client.post(
            "/v1/ai/document",
            json={"text": "Summarize quarterly cashflow figures.", "task": "summarize"},
        )
        assert res_err.status_code == 502
    finally:
        rate_limit_mod._ai_rate_limiter = None
        get_settings.cache_clear()


def test_ai_document_enforces_rate_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    import apps.api.src.rate_limit as rate_limit_mod
    from apps.api.src.config import get_settings

    monkeypatch.delenv("AI_WORKER_URL", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    rate_limit_mod._ai_rate_limiter = rate_limit_mod.SlidingWindowRateLimiter(2, redis_url=None)
    try:
        client = TestClient(create_app())
        for _ in range(2):
            r = client.post("/v1/ai/document", json={"text": "Hello", "task": "summarize"})
            assert r.status_code == 503
        blocked = client.post("/v1/ai/document", json={"text": "Hello", "task": "summarize"})
        assert blocked.status_code == 429
    finally:
        rate_limit_mod._ai_rate_limiter = None
        get_settings.cache_clear()
