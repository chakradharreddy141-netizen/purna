FROM python:3.12.9-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app:/app/workers/media-transcode

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    imagemagick \
    libvips42 \
    libheif1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY workers/media-transcode/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm -f /tmp/requirements.txt

COPY workers/media-transcode/policy.xml /tmp/purna-policy.xml
RUN mkdir -p /etc/ImageMagick-6 /etc/ImageMagick-7 && \
    cp /tmp/purna-policy.xml /etc/ImageMagick-6/policy.xml && \
    cp /tmp/purna-policy.xml /etc/ImageMagick-7/policy.xml && \
    chmod 644 /etc/ImageMagick-6/policy.xml /etc/ImageMagick-7/policy.xml && \
    rm -f /tmp/purna-policy.xml

COPY apps/api /app/apps/api
COPY workers/shared /app/workers/shared
COPY workers/media-transcode /app/workers/media-transcode

RUN groupadd --gid 10001 worker && \
    useradd --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin --no-create-home worker && \
    chmod -R a+rX /app && \
    chmod 1777 /tmp

USER 10001:10001

CMD ["celery", "-A", "media_worker.tasks:celery_app", "worker", "-Q", "media_transcode", "--concurrency=1", "--loglevel=info"]
