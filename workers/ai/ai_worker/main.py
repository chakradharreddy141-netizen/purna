"""Standalone opt-in GPU AI Worker supporting Modal / Cloud Run GPU / Docker.

Provides:
- POST /ai/v1/whisper   -> Whisper timestamped SRT / VTT / TXT transcription
- POST /ai/v1/ocr       -> PaddleOCR structured text & table markdown extraction
- POST /ai/v1/document  -> Provider-agnostic LLM summarize / translate / JSON extraction
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

app = FastAPI(title="Purna Optional GPU AI Worker", version="0.5.0")


def _format_ts(sec: float, vtt: bool) -> str:
    ms = max(0, int(round(sec * 1000)))
    h = ms // 3_600_000
    m = (ms % 3_600_000) // 60_000
    s = (ms % 60_000) // 1000
    rem = ms % 1000
    sep = "." if vtt else ","
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{rem:03d}"


@app.get("/health")
def ai_health() -> dict[str, object]:
    has_openai = bool(os.getenv("OPENAI_API_KEY"))
    has_gemini = bool(os.getenv("GEMINI_API_KEY"))
    has_whisper_pkg = False
    has_paddle_pkg = False
    try:
        import faster_whisper  # type: ignore  # noqa: F401
        has_whisper_pkg = True
    except ImportError:
        pass
    try:
        import paddleocr  # type: ignore  # noqa: F401
        has_paddle_pkg = True
    except ImportError:
        pass

    return {
        "status": "ok",
        "capabilities": {
            "whisper": has_whisper_pkg or has_openai,
            "paddleOcr": has_paddle_pkg,
            "llmDocument": has_openai or has_gemini,
        },
        "configuredProviders": {
            "openaiCompatible": has_openai,
            "openaiBaseUrl": os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1"),
            "gemini": has_gemini,
        },
    }


@app.post("/ai/v1/whisper")
async def transcribe_whisper(
    file: UploadFile = File(...),
    outputFormat: str = Form("srt"),
    language: str = Form("auto"),
) -> dict[str, Any]:
    fmt = outputFormat.lower() if outputFormat.lower() in ("srt", "vtt", "txt") else "srt"
    raw = await file.read()

    # Option 1: Local GPU faster-whisper
    try:
        from faster_whisper import WhisperModel  # type: ignore

        model_size = os.getenv("WHISPER_MODEL", "base")
        device = os.getenv("WHISPER_DEVICE", "auto")
        model = WhisperModel(model_size, device=device)
        with tempfile.TemporaryDirectory(prefix="purna_whisper_") as tmpdir:
            tmp_path = Path(tmpdir) / (file.filename or "audio.bin")
            tmp_path.write_bytes(raw)
            segments, info = model.transcribe(
                str(tmp_path),
                language=None if language in ("auto", "") else language,
            )
            seg_list = list(segments)

        if fmt == "txt":
            text = "\n".join(seg.text.strip() for seg in seg_list).strip()
        elif fmt == "vtt":
            cues = [f"{_format_ts(s.start, True)} --> {_format_ts(s.end, True)}\n{s.text.strip()}" for s in seg_list]
            text = "WEBVTT\n\n" + "\n\n".join(cues) + "\n"
        else:
            cues = [f"{idx}\n{_format_ts(s.start, False)} --> {_format_ts(s.end, False)}\n{s.text.strip()}" for idx, s in enumerate(seg_list, start=1)]
            text = "\n\n".join(cues) + "\n"

        return {"format": fmt, "language": getattr(info, "language", language), "text": text, "engine": "faster-whisper"}
    except ImportError:
        pass

    # Option 2: OpenAI-compatible /audio/transcriptions API
    api_key = os.getenv("OPENAI_API_KEY")
    if api_key:
        base_url = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
        resp_fmt = "vtt" if fmt == "vtt" else ("srt" if fmt == "srt" else "text")
        async with httpx.AsyncClient(timeout=120.0) as client:
            res = await client.post(
                f"{base_url}/audio/transcriptions",
                headers={"Authorization": f"Bearer {api_key}"},
                files={"file": (file.filename or "audio.mp3", raw, file.content_type or "audio/mpeg")},
                data={"model": os.getenv("WHISPER_API_MODEL", "whisper-1"), "response_format": resp_fmt},
            )
        if res.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"Upstream Whisper API error: {res.text[:300]}")
        return {"format": fmt, "language": language, "text": res.text, "engine": "openai-whisper"}

    raise HTTPException(
        status_code=503,
        detail="Cloud Whisper AI is not configured. Install faster-whisper in workers/ai or set OPENAI_API_KEY.",
    )


@app.post("/ai/v1/ocr")
async def extract_paddle_ocr(
    file: UploadFile = File(...),
    language: str = Form("en"),
) -> dict[str, Any]:
    raw = await file.read()
    try:
        from paddleocr import PaddleOCR  # type: ignore

        ocr = PaddleOCR(use_angle_cls=True, lang=language or "en", show_log=False)
        with tempfile.TemporaryDirectory(prefix="purna_paddle_") as tmpdir:
            img_path = Path(tmpdir) / (file.filename or "scan.png")
            img_path.write_bytes(raw)
            res = ocr.ocr(str(img_path), cls=True)
        lines: list[str] = []
        for page in res or []:
            for det in page or []:
                lines.append(str(det[1][0]))
        return {"text": "\n".join(lines), "lineCount": len(lines), "engine": "paddleocr"}
    except ImportError:
        raise HTTPException(
            status_code=503,
            detail="Optional PaddleOCR GPU engine is not installed. Use Purna built-in offline Tesseract OCR instead.",
        )


class DocumentAiRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=250_000)
    task: str = Field(default="summarize")
    targetLanguage: str = Field(default="English")
    schemaHint: str = Field(default="")


async def run_provider_agnostic_llm(req: DocumentAiRequest) -> dict[str, Any]:
    instruction = {
        "summarize": "Provide a concise technical summary with key facts, dates, and action items.",
        "translate": f"Translate accurately into {req.targetLanguage} preserving structure and numbers.",
        "extract-json": f"Extract structured valid JSON matching these fields/schema: {req.schemaHint or 'title, entities, keyValues, summary'}. Return JSON only.",
    }.get(req.task, "Analyze and extract key points concisely.")

    prompt = f"{instruction}\n\nDocument content:\n{req.text[:80_000]}"

    gemini_key = os.getenv("GEMINI_API_KEY")
    if gemini_key:
        model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={gemini_key}"
        async with httpx.AsyncClient(timeout=90.0) as client:
            res = await client.post(
                url,
                json={"contents": [{"parts": [{"text": prompt}]}]},
            )
        if res.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"Gemini API error: {res.text[:300]}")
        data = res.json()
        out_text = data["candidates"][0]["content"]["parts"][0]["text"]
        return {"provider": "gemini", "model": model, "task": req.task, "output": out_text}

    openai_key = os.getenv("OPENAI_API_KEY")
    openai_base = os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    if openai_key or os.getenv("OPENAI_BASE_URL"):
        model = os.getenv("OPENAI_MODEL", "gpt-4o-mini")
        headers = {"Authorization": f"Bearer {openai_key}"} if openai_key else {}
        async with httpx.AsyncClient(timeout=90.0) as client:
            res = await client.post(
                f"{openai_base}/chat/completions",
                headers=headers,
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0.2,
                },
            )
        if res.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"OpenAI-compatible API error: {res.text[:300]}")
        data = res.json()
        out_text = data["choices"][0]["message"]["content"]
        return {"provider": "openai-compatible", "model": model, "task": req.task, "output": out_text}

    raise HTTPException(
        status_code=503,
        detail="Cloud LLM Document Assistant is unconfigured. Set GEMINI_API_KEY or OPENAI_API_KEY / OPENAI_BASE_URL to enable AI summarization, translation, or schema extraction.",
    )


@app.post("/ai/v1/document")
async def process_document_ai(req: DocumentAiRequest) -> dict[str, Any]:
    return await run_provider_agnostic_llm(req)
