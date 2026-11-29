FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app:/app/workers/ai

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY workers/ai/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

# Note: Install faster-whisper and paddleocr in GPU image builds when deploying AI endpoints:
# RUN pip install --no-cache-dir faster-whisper paddlepaddle paddleocr

COPY workers/ai /app/workers/ai

EXPOSE 8010

CMD ["uvicorn", "ai_worker.main:app", "--host", "0.0.0.0", "--port", "8010"]
