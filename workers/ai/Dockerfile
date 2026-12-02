FROM python:3.12.9-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app:/app/workers/ai

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY workers/ai/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm -f /tmp/requirements.txt

# Note: Install faster-whisper and paddleocr in GPU image builds when deploying AI endpoints:
# RUN pip install --no-cache-dir faster-whisper paddlepaddle paddleocr

COPY workers/shared /app/workers/shared
COPY workers/ai /app/workers/ai

RUN groupadd --gid 10001 worker && \
    useradd --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin --no-create-home worker && \
    chmod -R a+rX /app && \
    chmod 1777 /tmp

USER 10001:10001

EXPOSE 8010

CMD ["uvicorn", "ai_worker.main:app", "--host", "0.0.0.0", "--port", "8010"]
