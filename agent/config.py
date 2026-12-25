"""Runtime configuration for the Margaret voice agent.

Environment variables are validated in one place so a missing key fails fast
with a clear message instead of crashing mid-conversation.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Literal, Mapping

TTSProvider = Literal["cartesia", "elevenlabs"]
LLMProvider = Literal["gemini", "groq"]
VALID_TTS_PROVIDERS: tuple[TTSProvider, ...] = ("cartesia", "elevenlabs")
DEFAULT_TTS_PROVIDER: TTSProvider = "cartesia"
# Explicit LiveKit dispatch target (must match AGENT_NAME in web/lib/contract.ts).
AGENT_NAME = "margaret"

# Speech-to-text (Deepgram Nova-3, multilingual streaming).
STT_MODEL = "nova-3"
STT_LANGUAGE = "multi"
STT_ENDPOINTING_MS = 500
STT_KEYTERMS: tuple[str, ...] = ("Margaret",)

# Turn handling: disable preemptive generation to avoid wasted LLM/TTS on
# partial utterances, give students room to pause, and cap runaway monologues.
PREEMPTIVE_GENERATION_ENABLED = False
ENDPOINTING_MIN_DELAY_S = 0.8
ENDPOINTING_MAX_DELAY_S = 3.5
USER_TURN_MAX_WORDS = 150
USER_TURN_MAX_DURATION_S = 45.0

# Session lifetime and cost-abuse guardrails.
MAX_SESSION_SECONDS = 300
IDLE_TIMEOUT_SECONDS = 60
MAX_TURNS_PER_SESSION = 25

# Primary and fallback LLM settings.
# Note: keep default thinking config (no thinking_level="low") on Gemini 3.5 Flash-Lite
# so thinking tokens don't add ~1s TTFT or truncate spoken replies.
LLM_MODEL = "gemini-3.5-flash-lite"
FALLBACK_LLM_MODEL = "openai/gpt-oss-120b"
LLM_ATTEMPT_TIMEOUT_S = 6.0
LLM_MAX_OUTPUT_TOKENS = 250
FEEDBACK_MAX_OUTPUT_TOKENS = 420

# Cartesia Sonic-3 (primary default voice: Tamsin; valid speed range: 0.6–2.0).
CARTESIA_MODEL = "sonic-3"
CARTESIA_VOICE_ID = "24894159-1d4e-4b7c-80ca-4ae37dce9400"
CARTESIA_SPEED = 0.82

# ElevenLabs Flash v2.5 (selected voice: Eleanor; premade free-tier fallback: Lily).
# Use uncompressed pcm_24000 to avoid the plugin's default lossy mp3_22050_32 and resampling.
# VoiceSettings.speed valid range is 0.8–1.2.
ELEVENLABS_MODEL = "eleven_flash_v2_5"
ELEVENLABS_ENCODING = "pcm_24000"
ELEVENLABS_VOICE_ID = "BZ8Vc3lrrdiGu7LqUZWj"
ELEVENLABS_FALLBACK_VOICE_ID = "pFZP5JQG7iQjIQuC4Bku"
ELEVENLABS_SPEED = 0.80
ELEVENLABS_STABILITY = 0.70

# Verified standard API pricing (USD) used for session logs and the collapsible UI estimate pill.
# Deepgram Nova-3 streaming multilingual PAYG rate ($0.0092/min; Growth tier $0.0050–$0.0078/min).
DEEPGRAM_STT_USD_PER_MIN = 0.0092
# Google AI Studio Gemini 3.5 Flash-Lite paid tier (output includes thinking tokens).
GEMINI_INPUT_USD_PER_1M_TOKENS = 0.30
GEMINI_OUTPUT_USD_PER_1M_TOKENS = 2.50
# Groq openai/gpt-oss-120b API pricing (console.groq.com).
GROQ_INPUT_USD_PER_1M_TOKENS = 0.33
GROQ_OUTPUT_USD_PER_1M_TOKENS = 0.71
# Cartesia Sonic-3 Pro effective rate ($5/mo for 100k credits; ~1 credit/char).
CARTESIA_USD_PER_1M_CHARS = 50.00
# ElevenLabs Flash v2.5 API rate ($0.04 per 1,000 characters).
ELEVENLABS_USD_PER_1M_CHARS = 40.00

# Only core provider keys are required at startup; GROQ_API_KEY enables LLM failover.
REQUIRED_ENV_VARS: tuple[str, ...] = (
    "DEEPGRAM_API_KEY",
    "GOOGLE_API_KEY",
    "CARTESIA_API_KEY",
    "ELEVEN_API_KEY",
)


@dataclass(frozen=True, slots=True)
class Settings:
    """Validated provider credentials passed explicitly to each plugin."""

    deepgram_api_key: str
    google_api_key: str
    cartesia_api_key: str
    elevenlabs_api_key: str
    groq_api_key: str = ""

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        """Build settings from a mapping (defaults to os.environ) or raise RuntimeError."""
        source = os.environ if env is None else env
        missing = [name for name in REQUIRED_ENV_VARS if not (source.get(name) or "").strip()]
        if missing:
            raise RuntimeError(
                "Missing required environment variables: "
                + ", ".join(missing)
                + ". Copy agent/.env.example to agent/.env and fill them in."
            )
        return cls(
            deepgram_api_key=source["DEEPGRAM_API_KEY"].strip(),
            google_api_key=source["GOOGLE_API_KEY"].strip(),
            cartesia_api_key=source["CARTESIA_API_KEY"].strip(),
            elevenlabs_api_key=source["ELEVEN_API_KEY"].strip(),
            groq_api_key=(source.get("GROQ_API_KEY") or "").strip(),
        )


def parse_voice(metadata: str | None) -> TTSProvider:
    """Read the voice choice from participant metadata, falling back safely."""
    if not metadata:
        return DEFAULT_TTS_PROVIDER
    try:
        raw = json.loads(metadata)
    except (json.JSONDecodeError, TypeError):
        return DEFAULT_TTS_PROVIDER
    requested = raw.get("voice") if isinstance(raw, dict) else None
    if requested in VALID_TTS_PROVIDERS:
        return requested
    return DEFAULT_TTS_PROVIDER
