"""Wire contracts for DataChannel messages between the agent and the web UI."""

from __future__ import annotations

import json
from typing import Literal, TypedDict
from uuid import uuid4

TRANSCRIPT_TOPIC = "margaret.transcript"
METRICS_TOPIC = "margaret.metrics"
SUPPORT_TOPIC = "margaret.support"
FEEDBACK_TOPIC = "margaret.feedback"
FEEDBACK_REQUEST_TOPIC = "margaret.feedback.request"
MAX_TRANSCRIPT_CHARS = 2000
MAX_FEEDBACK_FIELD_CHARS = 320

TranscriptRole = Literal["user", "assistant"]


class TranscriptEvent(TypedDict):
    """Finalized chat turn rendered by the turn-by-turn preview in the browser."""

    type: Literal["transcript"]
    id: str
    role: TranscriptRole
    text: str


class MetricsEvent(TypedDict):
    """Compact session cost, remaining cap time, and last-turn latency snapshot."""

    type: Literal["metrics"]
    llmProvider: str
    ttsProvider: str
    ttsFailover: bool
    turn: int
    ttftMs: int | None
    ttfbMs: int | None
    e2eMs: int | None
    costUsd: float
    costSttUsd: float
    costLlmUsd: float
    costTtsUsd: float
    remainingSeconds: int
    maxSessionSeconds: int


class SupportEvent(TypedDict):
    """Out-of-character safety pause emitted when distress support triggers."""

    type: Literal["support"]
    message: str
    reason: str


class FeedbackEvent(TypedDict):
    """Short end-of-session coaching feedback on communication, consent, and dignity."""

    type: Literal["feedback"]
    communication: str
    consent: str
    dignity: str
    nextStep: str


def build_transcript_event(
    item_id: str | None,
    role: str,
    text: str | None,
) -> TranscriptEvent | None:
    """Normalize a finalized chat item into the transcript contract.

    Returns None for non-conversation roles or empty text so callers can skip
    publishing. Text is single-line normalized and bounded to keep every payload
    comfortably inside one reliable DataChannel packet.
    """
    if role not in ("user", "assistant"):
        return None
    cleaned = " ".join((text or "").split())
    if not cleaned:
        return None
    if len(cleaned) > MAX_TRANSCRIPT_CHARS:
        cleaned = cleaned[: MAX_TRANSCRIPT_CHARS - 3].rstrip() + "..."
    return {
        "type": "transcript",
        "id": item_id or uuid4().hex,
        "role": role,
        "text": cleaned,
    }


def _clamp_feedback_field(value: object, default: str) -> str:
    if not isinstance(value, str):
        return default
    cleaned = " ".join(value.split())
    if not cleaned:
        return default
    if len(cleaned) > MAX_FEEDBACK_FIELD_CHARS:
        return cleaned[: MAX_FEEDBACK_FIELD_CHARS - 3].rstrip() + "..."
    return cleaned


def parse_feedback_json(raw_text: str) -> FeedbackEvent | None:
    """Extract and validate a FeedbackEvent from an LLM JSON response."""
    text = (raw_text or "").strip()
    if not text:
        return None
    # Strip optional markdown fences if a fallback model adds them despite instructions.
    if text.startswith("```"):
        lines = [line for line in text.splitlines() if not line.strip().startswith("```")]
        text = "\n".join(lines).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        parsed = json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return None
    if not isinstance(parsed, dict):
        return None
    return {
        "type": "feedback",
        "communication": _clamp_feedback_field(
            parsed.get("communication"),
            "Not enough dialogue was captured to assess communication closely.",
        ),
        "consent": _clamp_feedback_field(
            parsed.get("consent"),
            "Not enough dialogue was captured to assess consent and choice-offering.",
        ),
        "dignity": _clamp_feedback_field(
            parsed.get("dignity"),
            "Not enough dialogue was captured to assess dignity and warmth.",
        ),
        "nextStep": _clamp_feedback_field(
            parsed.get("nextStep"),
            "Have a few more unhurried turns covering introductions, comfort, and choice.",
        ),
    }
