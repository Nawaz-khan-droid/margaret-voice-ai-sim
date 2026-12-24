# Minimal production image for LiveKit Cloud (`lk agent deploy`).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN useradd --create-home --shell /bin/bash appuser

COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY agent.py config.py events.py prompt.py telemetry.py ./

RUN chown -R appuser:appuser /app
USER appuser

# Pre-download plugin model assets (e.g. Silero VAD) at build time for faster startup.
RUN python agent.py download-files

CMD ["python", "agent.py", "start"]
