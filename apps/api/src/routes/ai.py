"""Optional Cloud AI proxy and status endpoints (100% opt-in via env vars)."""

from __future__ import annotations

import os
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from apps.api.src.rate_limit import client_ip_from_request, get_ai_rate_limiter

router = APIRouter(prefix="/v1/ai", tags=["ai"])


@router.get("/status")
async def ai_status() -> dict[str, Any]:
    ai_worker_url = (os.getenv("AI_WORKER_URL") or "").strip() or None
    has_gemini = bool(os.getenv("GEMINI_API_KEY", "").strip())
    has_openai = bool(os.getenv("OPENAI_API_KEY", "").strip())

    if ai_worker_url:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                r = await client.get(f"{ai_worker_url.rstrip('/')}/health")
            if r.status_code == 200:
                worker_payload = r.json()
                if isinstance(worker_payload, dict):
                    return {"configured": True, "mode": "gpu-worker", "worker": worker_payload}
        except (httpx.HTTPError, ValueError):
            pass

    return {
        "configured": has_gemini or has_openai,
        "mode": "direct-llm" if (has_gemini or has_openai) else "unconfigured",
        "capabilities": {
            "whisper": bool(ai_worker_url or has_openai),
            "paddleOcr": bool(ai_worker_url),
            "llmDocument": has_gemini or has_openai or bool(ai_worker_url),
        },
        "hint": "Optional Cloud AI activates when AI_WORKER_URL, GEMINI_API_KEY, or OPENAI_API_KEY is configured. Local Tesseract OCR always works offline.",
    }


class AiDocumentBody(BaseModel):
    text: str = Field(..., min_length=1, max_length=250_000)
    task: str = Field(default="summarize")
    targetLanguage: str = Field(default="English")
    schemaHint: str = Field(default="")


@router.post("/document")
async def run_document_ai(body: AiDocumentBody, request: Request) -> dict[str, Any]:
    get_ai_rate_limiter().check(client_ip_from_request(request))

    ai_worker_url = (os.getenv("AI_WORKER_URL") or "").strip() or None
    ai_worker_secret = (os.getenv("AI_WORKER_SECRET") or "").strip()
    worker_headers = {"Authorization": f"Bearer {ai_worker_secret}"} if ai_worker_secret else {}
    if ai_worker_url:
        try:
            async with httpx.AsyncClient(timeout=90.0) as client:
                res = await client.post(
                    f"{ai_worker_url.rstrip('/')}/ai/v1/document",
                    headers=worker_headers,
                    json=body.model_dump(),
                )
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=502, detail="AI worker request failed.") from exc

        if res.status_code >= 400:
            try:
                err_json = res.json()
                detail = (
                    str(err_json.get("detail") or res.text[:300])
                    if isinstance(err_json, dict)
                    else res.text[:300]
                )
            except ValueError:
                detail = res.text[:300]
            raise HTTPException(status_code=res.status_code, detail=detail)

        try:
            data = res.json()
        except ValueError as exc:
            raise HTTPException(status_code=502, detail="AI worker returned invalid JSON.") from exc
        if not isinstance(data, dict):
            raise HTTPException(status_code=502, detail="AI worker returned unexpected payload.")
        return data

    from workers.ai.ai_worker.main import DocumentAiRequest, run_provider_agnostic_llm

    try:
        return await run_provider_agnostic_llm(
            DocumentAiRequest(
                text=body.text,
                task=body.task,
                targetLanguage=body.targetLanguage,
                schemaHint=body.schemaHint,
            )
        )
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(
            status_code=502,
            detail="Upstream LLM provider returned an invalid or failed response.",
        ) from exc
