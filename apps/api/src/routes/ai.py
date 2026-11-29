"""Optional Cloud AI proxy and status endpoints (100% opt-in via env vars)."""

from __future__ import annotations

import os
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(prefix="/v1/ai", tags=["ai"])


@router.get("/status")
async def ai_status() -> dict[str, Any]:
    ai_worker_url = os.getenv("AI_WORKER_URL")
    has_gemini = bool(os.getenv("GEMINI_API_KEY"))
    has_openai = bool(os.getenv("OPENAI_API_KEY") or os.getenv("OPENAI_BASE_URL"))

    if ai_worker_url:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                r = await client.get(f"{ai_worker_url.rstrip('/')}/health")
            if r.status_code == 200:
                return {"configured": True, "mode": "gpu-worker", "worker": r.json()}
        except Exception:
            pass

    return {
        "configured": has_gemini or has_openai,
        "mode": "direct-llm" if (has_gemini or has_openai) else "unconfigured",
        "capabilities": {
            "whisper": bool(ai_worker_url or os.getenv("OPENAI_API_KEY")),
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
async def run_document_ai(body: AiDocumentBody) -> dict[str, Any]:
    ai_worker_url = os.getenv("AI_WORKER_URL")
    if ai_worker_url:
        async with httpx.AsyncClient(timeout=90.0) as client:
            res = await client.post(f"{ai_worker_url.rstrip('/')}/ai/v1/document", json=body.model_dump())
        if res.status_code >= 400:
            raise HTTPException(status_code=res.status_code, detail=res.json().get("detail", res.text))
        return res.json()

    from workers.ai.ai_worker.main import DocumentAiRequest, run_provider_agnostic_llm

    return await run_provider_agnostic_llm(
        DocumentAiRequest(
            text=body.text,
            task=body.task,
            targetLanguage=body.targetLanguage,
            schemaHint=body.schemaHint,
        )
    )
