# Raasta backend: FastAPI API. Works on Render, Hugging Face Spaces, Cloud Run, Koyeb or any VM.
# The host sets $PORT; configuration comes from environment variables (see .env.example), never a baked-in .env.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /srv/backend

# dependencies first, so code edits don't reinstall them
COPY pyproject.toml ./
RUN mkdir app && touch app/__init__.py && pip install -e . && rm -rf app

COPY app ./app
COPY data ./data

RUN useradd --create-home --uid 1000 raasta && chown -R raasta /srv
USER raasta

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD python -c "import os,urllib.request;urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/health',timeout=4)"
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
