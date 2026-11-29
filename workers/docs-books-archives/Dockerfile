FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app:/app/workers/docs-books-archives

RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-calc \
    libreoffice-impress \
    fonts-dejavu-core \
    pandoc \
    calibre \
    poppler-utils \
    qpdf \
    ghostscript \
    p7zip-full \
    unrar-free \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY workers/docs-books-archives/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

COPY apps/api /app/apps/api
COPY workers/shared /app/workers/shared
COPY workers/docs-books-archives /app/workers/docs-books-archives

CMD ["celery", "-A", "docs_worker.tasks:celery_app", "worker", "-Q", "docs_books_archives", "--concurrency=2", "--loglevel=info"]
