"""Lightweight cost and latency tracking for a voice session.

Rates live in config.py and are based on published provider API pricing.
Final totals are logged in [SESSION_SUMMARY] and per-turn snapshots are
published over the margaret.metrics DataChannel for the collapsible UI pill.
"""

from __future__ import annotations

from dataclasses import dataclass

from config import (
    CARTESIA_USD_PER_1M_CHARS,
    DEEPGRAM_STT_USD_PER_MIN,
    ELEVENLABS_USD_PER_1M_CHARS,
    GEMINI_INPUT_USD_PER_1M_TOKENS,
    GEMINI_OUTPUT_USD_PER_1M_TOKENS,
    GROQ_INPUT_USD_PER_1M_TOKENS,
    GROQ_OUTPUT_USD_PER_1M_TOKENS,
    LLMProvider,
    TTSProvider,
)


def detect_llm_provider(label: str | None, fallback: LLMProvider = "gemini") -> LLMProvider:
    """Infer which LLM provider emitted a metric from its plugin label."""
    lower = (label or "").lower()
    if "groq" in lower:
        return "groq"
    if "google" in lower or "gemini" in lower:
        return "gemini"
    return fallback


def detect_tts_provider(label: str | None, fallback: TTSProvider = "cartesia") -> TTSProvider:
    """Infer which TTS provider emitted a metric from its plugin label."""
    lower = (label or "").lower()
    if "elevenlabs" in lower:
        return "elevenlabs"
    if "cartesia" in lower:
        return "cartesia"
    return fallback


@dataclass(slots=True)
class SessionCostTracker:
    """Accumulates usage emitted by LiveKit Agents metrics events."""

    stt_audio_s: float = 0.0
    gemini_input_tokens: int = 0
    gemini_output_tokens: int = 0
    groq_input_tokens: int = 0
    groq_output_tokens: int = 0
    cartesia_chars: int = 0
    elevenlabs_chars: int = 0
    llm_failovers: int = 0
    tts_failovers: int = 0
    turns: int = 0

    def record_stt(self, audio_duration_s: float) -> None:
        if audio_duration_s > 0:
            self.stt_audio_s += audio_duration_s

    def record_llm(
        self,
        provider: LLMProvider,
        *,
        input_tokens: int,
        output_tokens: int,
        reasoning_tokens: int = 0,
    ) -> None:
        in_tok = max(0, int(input_tokens))
        # Gemini bills thinking tokens at the output rate; avoid double-counting if
        # completion_tokens already includes reasoning_tokens.
        out_tok = max(0, int(output_tokens))
        if provider == "groq":
            self.groq_input_tokens += in_tok
            self.groq_output_tokens += out_tok
        else:
            self.gemini_input_tokens += in_tok
            self.gemini_output_tokens += max(out_tok, int(reasoning_tokens))

    def record_tts(self, provider: TTSProvider, characters_count: int) -> None:
        chars = max(0, int(characters_count))
        if provider == "elevenlabs":
            self.elevenlabs_chars += chars
        else:
            self.cartesia_chars += chars

    def breakdown_usd(self) -> dict[str, float]:
        stt = (self.stt_audio_s / 60.0) * DEEPGRAM_STT_USD_PER_MIN
        gemini = (
            (self.gemini_input_tokens / 1_000_000.0) * GEMINI_INPUT_USD_PER_1M_TOKENS
            + (self.gemini_output_tokens / 1_000_000.0) * GEMINI_OUTPUT_USD_PER_1M_TOKENS
        )
        groq = (
            (self.groq_input_tokens / 1_000_000.0) * GROQ_INPUT_USD_PER_1M_TOKENS
            + (self.groq_output_tokens / 1_000_000.0) * GROQ_OUTPUT_USD_PER_1M_TOKENS
        )
        cartesia = (self.cartesia_chars / 1_000_000.0) * CARTESIA_USD_PER_1M_CHARS
        elevenlabs = (self.elevenlabs_chars / 1_000_000.0) * ELEVENLABS_USD_PER_1M_CHARS
        total = stt + gemini + groq + cartesia + elevenlabs
        return {
            "stt": stt,
            "gemini": gemini,
            "groq": groq,
            "cartesia": cartesia,
            "elevenlabs": elevenlabs,
            "total": total,
        }

    def total_cost_usd(self) -> float:
        return self.breakdown_usd()["total"]
