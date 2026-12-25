"""LiveKit Agents worker for the Margaret aged-care voice simulation.

Core loop: Deepgram STT -> Gemini LLM (Groq fallback) -> Cartesia or ElevenLabs
TTS with native FallbackAdapter failover (free-tier premade Lily voice for
Cartesia fallback at pcm_24000). Uses worker-scoped AgentSession(userdata=SessionMemory())
so state stays in RAM for one room and drops on disconnect via shutdown callback.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from livekit import rtc
from livekit.agents import (
    Agent,
    AgentSession,
    ChatContext,
    ChatMessage,
    JobContext,
    JobProcess,
    RunContext,
    StopResponse,
    WorkerOptions,
    cli,
    function_tool,
    llm as lk_llm,
    metrics as lk_metrics,
    tts as lk_tts,
)
from livekit.agents.voice.agent_session import TurnHandlingOptions
from livekit.agents.voice.turn import (
    EndpointingOptions,
    PreemptiveGenerationOptions,
    UserTurnLimitOptions,
)
from livekit.plugins import cartesia, deepgram, elevenlabs, google, silero

# LiveKit plugins must be imported on the main thread (Windows uses thread executors).
try:
    from livekit.plugins import groq as lk_groq
except ImportError:
    lk_groq = None  # type: ignore[assignment]

from config import (
    AGENT_NAME,
    CARTESIA_MODEL,
    CARTESIA_SPEED,
    CARTESIA_VOICE_ID,
    ELEVENLABS_ENCODING,
    ELEVENLABS_FALLBACK_VOICE_ID,
    ELEVENLABS_MODEL,
    ELEVENLABS_SPEED,
    ELEVENLABS_STABILITY,
    ELEVENLABS_VOICE_ID,
    ENDPOINTING_MAX_DELAY_S,
    ENDPOINTING_MIN_DELAY_S,
    FALLBACK_LLM_MODEL,
    FEEDBACK_MAX_OUTPUT_TOKENS,
    IDLE_TIMEOUT_SECONDS,
    LLM_ATTEMPT_TIMEOUT_S,
    LLM_MAX_OUTPUT_TOKENS,
    LLM_MODEL,
    MAX_SESSION_SECONDS,
    MAX_TURNS_PER_SESSION,
    PREEMPTIVE_GENERATION_ENABLED,
    STT_ENDPOINTING_MS,
    STT_KEYTERMS,
    STT_LANGUAGE,
    STT_MODEL,
    USER_TURN_MAX_DURATION_S,
    USER_TURN_MAX_WORDS,
    LLMProvider,
    Settings,
    TTSProvider,
    parse_voice,
)
from events import (
    FEEDBACK_REQUEST_TOPIC,
    FEEDBACK_TOPIC,
    METRICS_TOPIC,
    SUPPORT_TOPIC,
    TRANSCRIPT_TOPIC,
    FeedbackEvent,
    MetricsEvent,
    SupportEvent,
    TranscriptEvent,
    build_transcript_event,
    parse_feedback_json,
)
from prompt import (
    FEEDBACK_SYSTEM_PROMPT,
    MARGARET_INSTRUCTIONS,
    PROMPT_VERSION,
    SUPPORT_MODE_BANNER_MESSAGE,
    SUPPORT_MODE_SPOKEN_LINE,
    SessionMemory,
    build_feedback_user_prompt,
    compute_wpm,
    contains_prompt_leak,
    format_delivery_note,
    is_role_switch_attempt,
    update_session_memory,
)
from telemetry import SessionCostTracker, detect_llm_provider, detect_tts_provider

# Loads agent/.env regardless of cwd; no-op on LiveKit Cloud where secrets are injected.
load_dotenv(Path(__file__).resolve().parent / ".env")

_raw_log_level = os.getenv("LOG_LEVEL", "INFO").upper()
_log_level = getattr(logging, _raw_log_level, logging.INFO)
if not isinstance(_log_level, int):
    _log_level = logging.INFO

logging.basicConfig(
    level=_log_level,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("margaret.agent")

GREETING = "Oh, hello. Do come in and have a seat."


def prewarm(proc: JobProcess) -> None:
    """Load the Silero VAD model once per worker process to cut job startup time."""
    proc.userdata["vad"] = silero.VAD.load()
    logger.info("Prewarmed Silero VAD prompt=%s", PROMPT_VERSION)


def build_tts(
    provider: TTSProvider,
    settings: Settings,
    *,
    voice_id: str | None = None,
) -> lk_tts.TTS:
    """Build a single TTS plugin instance for the chosen provider."""
    if provider == "elevenlabs":
        return elevenlabs.TTS(
            api_key=settings.elevenlabs_api_key,
            model=ELEVENLABS_MODEL,
            encoding=ELEVENLABS_ENCODING,
            voice_id=voice_id or ELEVENLABS_VOICE_ID,
            apply_text_normalization="on",
            voice_settings=elevenlabs.VoiceSettings(
                stability=ELEVENLABS_STABILITY,
                similarity_boost=0.80,
                speed=ELEVENLABS_SPEED,
                use_speaker_boost=True,
            ),
        )
    return cartesia.TTS(
        api_key=settings.cartesia_api_key,
        model=CARTESIA_MODEL,
        voice=voice_id or CARTESIA_VOICE_ID,
        speed=CARTESIA_SPEED,
        sample_rate=24000,
    )


def build_tts_chain(selected_voice: TTSProvider, settings: Settings) -> lk_tts.FallbackAdapter:
    """Build native LiveKit TTS FallbackAdapter with sticky failover.

    When Cartesia fails (e.g. HTTP 402 credits exhausted), fail over to ElevenLabs
    free-tier premade voice Lily and stay on it for the rest of the session so
    background recovery checks don't keep probing an exhausted provider.
    """
    if selected_voice == "cartesia":
        primary = build_tts("cartesia", settings)
        fallback = build_tts("elevenlabs", settings, voice_id=ELEVENLABS_FALLBACK_VOICE_ID)
    else:
        primary = build_tts("elevenlabs", settings, voice_id=ELEVENLABS_VOICE_ID)
        fallback = build_tts("cartesia", settings)
    return lk_tts.FallbackAdapter(
        tts=[primary, fallback],
        sample_rate=24000,
        max_retry_per_tts=0,
        sticky=True,
    )


def build_llm(settings: Settings, *, max_tokens: int = LLM_MAX_OUTPUT_TOKENS) -> lk_llm.LLM:
    """Build Gemini primary LLM with optional Groq native FallbackAdapter.

    Keep default thinking config on Gemini 3.5 Flash-Lite (0 thinking tokens).
    Set reasoning_effort='low' on Groq gpt-oss-120b so reasoning doesn't exhaust tokens.
    """
    primary = google.LLM(
        api_key=settings.google_api_key,
        model=LLM_MODEL,
        max_output_tokens=max_tokens,
    )
    if not settings.groq_api_key:
        return primary
    if lk_groq is None:
        logger.warning("[LLM] GROQ_API_KEY is set but livekit-plugins-groq is unavailable")
        return primary
    fallback = lk_groq.LLM(
        api_key=settings.groq_api_key,
        model=FALLBACK_LLM_MODEL,
        max_completion_tokens=max_tokens,
        reasoning_effort="low",
    )
    return lk_llm.FallbackAdapter(
        llm=[primary, fallback],
        attempt_timeout=LLM_ATTEMPT_TIMEOUT_S,
        max_retry_per_llm=0,
    )


async def _publish_json(room: rtc.Room, topic: str, event: dict[str, Any]) -> None:
    payload = json.dumps(event, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    try:
        await room.local_participant.publish_data(
            payload,
            reliable=True,
            topic=topic,
        )
    except Exception as exc:  # A dropped UI packet must never break the voice call.
        logger.warning("DataChannel publish failed topic=%s err=%s", topic, type(exc).__name__)


async def publish_transcript(room: rtc.Room, event: TranscriptEvent) -> None:
    await _publish_json(room, TRANSCRIPT_TOPIC, dict(event))


async def publish_metrics(room: rtc.Room, event: MetricsEvent) -> None:
    await _publish_json(room, METRICS_TOPIC, dict(event))


async def publish_support(room: rtc.Room, event: SupportEvent) -> None:
    await _publish_json(room, SUPPORT_TOPIC, dict(event))


async def publish_feedback(room: rtc.Room, event: FeedbackEvent) -> None:
    await _publish_json(room, FEEDBACK_TOPIC, dict(event))


def _to_ms(value: Any) -> int | None:
    if isinstance(value, (int, float)) and value > 0:
        return int(round(value * 1000))
    return None


def _ms(value: Any) -> str:
    ms = _to_ms(value)
    return f"{ms}ms" if ms is not None else "n/a"


def _empty_feedback() -> FeedbackEvent:
    return {
        "type": "feedback",
        "communication": "No visitor speech was captured in this session.",
        "consent": "Start a new session and practice asking permission before helping Margaret.",
        "dignity": "Use a warm, unhurried tone and offer practical comforts such as a warm room or towel.",
        "nextStep": "Try introducing yourself calmly and asking Margaret how she is feeling first.",
    }


async def generate_session_feedback(
    llm_node: lk_llm.LLM,
    transcript_lines: list[str],
    *,
    memory: SessionMemory,
) -> FeedbackEvent:
    """Produce concise end-of-session coaching feedback using the active LLM chain."""
    has_user_turn = any(line.startswith("Carer:") for line in transcript_lines)
    if not has_user_turn:
        return _empty_feedback()

    fb_ctx = lk_llm.ChatContext()
    fb_ctx.add_message(role="system", content=FEEDBACK_SYSTEM_PROMPT)
    fb_ctx.add_message(
        role="user",
        content=build_feedback_user_prompt(
            transcript_lines,
            interruptions=memory.interruptions,
            support_triggered=memory.support_mode_active,
            comforts_offered=memory.comforts_offered,
        ),
    )
    try:
        async with llm_node.chat(chat_ctx=fb_ctx) as stream:
            collected = await asyncio.wait_for(stream.collect(), timeout=12.0)
        parsed = parse_feedback_json(collected.text or "")
        if parsed is not None:
            return parsed
        logger.warning("[FEEDBACK] could not parse JSON from LLM output")
    except Exception as exc:
        logger.warning("[FEEDBACK] generation failed: %s", type(exc).__name__)
    return {
        "type": "feedback",
        "communication": "Session completed, though automated feedback could not be generated this time.",
        "consent": "Reflect on whether you asked permission, offered choices, and respected Margaret's pace.",
        "dignity": "Reflect on whether you acknowledged her feelings and protected her privacy and warmth.",
        "nextStep": "Try another short run focusing on slowing down and offering one practical choice first.",
    }


class MargaretAgent(Agent):
    """Margaret persona agent with structured SessionMemory and safety guardrails."""

    def __init__(self, *, room: rtc.Room, memory: SessionMemory) -> None:
        super().__init__(instructions=MARGARET_INSTRUCTIONS)
        self._room = room
        self._memory = memory
        self.pending_interruption = False
        self.user_speech_start_mono: float | None = None

    async def on_user_turn_completed(
        self, turn_ctx: ChatContext, new_message: ChatMessage
    ) -> None:
        # Hard lockout: once Support Mode triggers, never resume role-playing as Margaret.
        if self._memory.support_mode_active:
            raise StopResponse()

        text = (new_message.text_content or "").strip()
        wpm: float | None = None
        if self.user_speech_start_mono is not None:
            elapsed_s = time.monotonic() - self.user_speech_start_mono
            wpm = compute_wpm(text, elapsed_s)
            self.user_speech_start_mono = None

        interrupted = self.pending_interruption
        self.pending_interruption = False

        injection_detected = is_role_switch_attempt(text)
        if injection_detected:
            self._memory.injection_attempts += 1
            logger.warning(
                "[SAFETY] injection pattern detected count=%d",
                self._memory.injection_attempts,
            )

        update_session_memory(self._memory, text, wpm=wpm, interrupted=interrupted)

        note = format_delivery_note(
            wpm=wpm,
            interrupted=interrupted,
            total_interruptions=self._memory.interruptions,
            memory=self._memory,
            injection_detected=injection_detected,
        )
        if note:
            turn_ctx.add_message(role="system", content=note)

        logger.info(
            "[TURN] words=%d wpm=%s interrupted=%s total_interruptions=%d stage=%s comforts=%d",
            len(text.split()),
            f"{wpm:.0f}" if wpm is not None else "n/a",
            interrupted,
            self._memory.interruptions,
            self._memory.rapport_stage,
            len(self._memory.comforts_offered),
        )

    @function_tool()
    async def trigger_distress_support(self, ctx: RunContext[SessionMemory], reason: str) -> str:
        """Pause the role-play immediately if the visitor shows genuine personal distress.

        Args:
            reason: Brief neutral summary of the distress cue observed.
        """
        memory = ctx.userdata
        if memory.support_mode_active:
            return "Support mode is already active. Do not continue the role-play."
        memory.support_mode_active = True
        safe_reason = " ".join((reason or "").split())[:200]
        logger.warning(
            "[SAFETY] trigger_distress_support prompt=%s reason_len=%d",
            PROMPT_VERSION,
            len(safe_reason),
        )
        await publish_support(
            self._room,
            {
                "type": "support",
                "message": SUPPORT_MODE_BANNER_MESSAGE,
                "reason": safe_reason,
            },
        )
        return (
            "Step out of character now. Say this once calmly and do not role-play further: "
            f"{SUPPORT_MODE_SPOKEN_LINE}"
        )


async def entrypoint(ctx: JobContext) -> None:
    """Run one voice session inside its isolated LiveKit room."""
    settings = Settings.from_env()
    await ctx.connect()
    participant = await ctx.wait_for_participant()
    voice = parse_voice(participant.metadata)

    memory = SessionMemory()
    tracker = SessionCostTracker()
    active_llm: LLMProvider = "gemini"
    active_tts: TTSProvider = voice
    agent = MargaretAgent(room=ctx.room, memory=memory)
    transcript_lines: list[str] = []

    # Separate instance because JSON feedback needs a higher token cap than live voice turns.
    llm_node = build_llm(settings, max_tokens=LLM_MAX_OUTPUT_TOKENS)
    feedback_llm = build_llm(settings, max_tokens=FEEDBACK_MAX_OUTPUT_TOKENS)
    tts_adapter = build_tts_chain(voice, settings)

    if isinstance(llm_node, lk_llm.FallbackAdapter):

        @llm_node.on("llm_availability_changed")
        def _on_llm_availability(ev: Any) -> None:
            nonlocal active_llm
            llm_obj = getattr(ev, "llm", None)
            available = getattr(ev, "available", True)
            provider = detect_llm_provider(getattr(llm_obj, "label", ""), fallback=active_llm)
            if not available and provider == "gemini":
                active_llm = "groq"
                tracker.llm_failovers += 1
                logger.warning("[LLM] failover activated -> %s", FALLBACK_LLM_MODEL)
            elif available and provider == "gemini":
                active_llm = "gemini"

    @tts_adapter.on("tts_availability_changed")
    def _on_tts_availability(ev: Any) -> None:
        nonlocal active_tts
        tts_obj = getattr(ev, "tts", None)
        available = getattr(ev, "available", True)
        provider = detect_tts_provider(getattr(tts_obj, "label", ""), fallback=active_tts)
        if not available and provider == voice:
            alternate: TTSProvider = "elevenlabs" if voice == "cartesia" else "cartesia"
            active_tts = alternate
            tracker.tts_failovers += 1
            logger.warning("[TTS] failover activated %s -> %s", voice, alternate)
        elif available and provider == voice:
            active_tts = voice

    session = AgentSession[SessionMemory](
        userdata=memory,
        vad=ctx.proc.userdata.get("vad") or silero.VAD.load(),
        stt=deepgram.STT(
            api_key=settings.deepgram_api_key,
            model=STT_MODEL,
            language=STT_LANGUAGE,
            interim_results=True,
            smart_format=True,
            endpointing_ms=STT_ENDPOINTING_MS,
            keyterm=list(STT_KEYTERMS),
        ),
        llm=llm_node,
        tts=tts_adapter,
        turn_handling=TurnHandlingOptions(
            endpointing=EndpointingOptions(
                mode="dynamic",
                min_delay=ENDPOINTING_MIN_DELAY_S,
                max_delay=ENDPOINTING_MAX_DELAY_S,
            ),
            preemptive_generation=PreemptiveGenerationOptions(
                enabled=PREEMPTIVE_GENERATION_ENABLED,
            ),
            user_turn_limit=UserTurnLimitOptions(
                max_words=USER_TURN_MAX_WORDS,
                max_duration=USER_TURN_MAX_DURATION_S,
            ),
        ),
    )

    # Hold strong references to background tasks so asyncio cannot GC them mid-flight.
    pending: set[asyncio.Task[None]] = set()
    started_mono = time.monotonic()
    last_activity_mono = started_mono
    agent_speaking = False
    shutdown_event = asyncio.Event()
    feedback_sent = False
    feedback_lock = asyncio.Lock()

    async def _on_shutdown_summary() -> None:
        elapsed_s = time.monotonic() - started_mono
        breakdown = tracker.breakdown_usd()
        logger.info(
            "[SESSION_SUMMARY] room=%s duration_s=%.1f turns=%d interruptions=%d "
            "support_triggered=%s injection_attempts=%d stage=%s comforts=%d "
            "llm_failovers=%d tts_failovers=%d stt_audio_s=%.1f "
            "gemini_tok=%d/%d groq_tok=%d/%d cartesia_chars=%d elevenlabs_chars=%d "
            "cost_stt=$%.5f cost_llm=$%.5f cost_tts=$%.5f total_est=$%.5f",
            ctx.room.name,
            elapsed_s,
            tracker.turns,
            memory.interruptions,
            memory.support_mode_active,
            memory.injection_attempts,
            memory.rapport_stage,
            len(memory.comforts_offered),
            tracker.llm_failovers,
            tracker.tts_failovers,
            tracker.stt_audio_s,
            tracker.gemini_input_tokens,
            tracker.gemini_output_tokens,
            tracker.groq_input_tokens,
            tracker.groq_output_tokens,
            tracker.cartesia_chars,
            tracker.elevenlabs_chars,
            breakdown["stt"],
            breakdown["gemini"] + breakdown["groq"],
            breakdown["cartesia"] + breakdown["elevenlabs"],
            breakdown["total"],
        )
        # Explicitly clear ephemeral per-room state before worker teardown.
        memory.clear()
        transcript_lines.clear()

    ctx.add_shutdown_callback(_on_shutdown_summary)

    async def _disconnect_then_shutdown(reason: str) -> None:
        try:
            await ctx.room.disconnect()
        except Exception as exc:
            logger.warning("Room disconnect failed reason=%s err=%s", reason, type(exc).__name__)
        ctx.shutdown(reason)

    def _request_shutdown(reason: str, *, disconnect_room: bool = False) -> None:
        if shutdown_event.is_set():
            return
        shutdown_event.set()
        logger.info("Shutting down session room=%s reason=%s", ctx.room.name, reason)
        if disconnect_room:
            task = asyncio.create_task(_disconnect_then_shutdown(reason))
            pending.add(task)
            task.add_done_callback(pending.discard)
            return
        ctx.shutdown(reason)

    async def _send_feedback_and_close(reason: str) -> None:
        nonlocal feedback_sent
        async with feedback_lock:
            if feedback_sent or shutdown_event.is_set():
                return
            feedback_sent = True
        try:
            session.interrupt()
        except Exception:
            pass
        # Preserve whether real distress triggered before temporarily locking role-play during wrap-up.
        was_support_triggered = memory.support_mode_active
        memory.support_mode_active = True
        feedback = await generate_session_feedback(
            feedback_llm,
            transcript_lines,
            memory=SessionMemory(
                comforts_offered=set(memory.comforts_offered),
                interruptions=memory.interruptions,
                support_mode_active=was_support_triggered,
            ),
        )
        await publish_feedback(ctx.room, feedback)
        logger.info("[FEEDBACK] published room=%s reason=%s", ctx.room.name, reason)
        await asyncio.sleep(0.25)
        _request_shutdown(reason, disconnect_room=True)

    @session.on("agent_state_changed")
    def _on_agent_state(ev: Any) -> None:
        nonlocal agent_speaking
        new_state = str(getattr(ev, "new_state", ""))
        agent_speaking = new_state == "speaking"

    @session.on("user_state_changed")
    def _on_user_state(ev: Any) -> None:
        # Only track interruption & speech timing here; idle timeout resets on REAL
        # transcribed speech so empty VAD/noise triggers cannot keep the room alive.
        new_state = str(getattr(ev, "new_state", ""))
        if new_state == "speaking":
            if agent_speaking:
                agent.pending_interruption = True
            agent.user_speech_start_mono = time.monotonic()

    @session.on("user_input_transcribed")
    def _on_user_transcribed(ev: Any) -> None:
        nonlocal last_activity_mono
        transcript = str(getattr(ev, "transcript", "") or "").strip()
        # Require finalized text so spurious interim noise partials cannot defeat the 60s idle cap.
        is_final = bool(getattr(ev, "is_final", False))
        if transcript and is_final:
            last_activity_mono = time.monotonic()

    @session.on("metrics_collected")
    def _on_metrics_collected(ev: Any) -> None:
        m = getattr(ev, "metrics", None)
        if isinstance(m, lk_metrics.STTMetrics):
            tracker.record_stt(float(getattr(m, "audio_duration", 0.0) or 0.0))
        elif isinstance(m, lk_metrics.LLMMetrics):
            provider = detect_llm_provider(getattr(m, "label", ""), fallback=active_llm)
            tracker.record_llm(
                provider,
                input_tokens=int(getattr(m, "prompt_tokens", 0) or 0),
                output_tokens=int(getattr(m, "completion_tokens", 0) or 0),
                reasoning_tokens=int(getattr(m, "reasoning_tokens", 0) or 0),
            )
            logger.info(
                "[LLM] provider=%s ttft=%s in_tok=%d out_tok=%d think_tok=%d",
                provider,
                _ms(getattr(m, "ttft", None)),
                int(getattr(m, "prompt_tokens", 0) or 0),
                int(getattr(m, "completion_tokens", 0) or 0),
                int(getattr(m, "reasoning_tokens", 0) or 0),
            )
        elif isinstance(m, lk_metrics.TTSMetrics):
            provider = detect_tts_provider(getattr(m, "label", ""), fallback=active_tts)
            chars = int(getattr(m, "characters_count", 0) or 0)
            tracker.record_tts(provider, chars)
            logger.info(
                "[TTS] provider=%s ttfb=%s chars=%d audio_s=%.2f",
                provider,
                _ms(getattr(m, "ttfb", None)),
                chars,
                float(getattr(m, "audio_duration", 0.0) or 0.0),
            )

    @session.on("conversation_item_added")
    def _on_conversation_item_added(ev: Any) -> None:
        nonlocal last_activity_mono
        item = getattr(ev, "item", None)
        role = str(getattr(item, "role", ""))
        raw_text = str(getattr(item, "text_content", "") or "")
        # Runs after TTS synthesis, so this scrubs the transcript/feedback history (not already-spoken audio).
        if role == "assistant" and contains_prompt_leak(raw_text):
            logger.warning("[SAFETY] blocked potential prompt leak in assistant transcript")
            raw_text = "Oh, I'm not sure what you mean by that. Shall we just take things slowly?"
        event = build_transcript_event(
            item_id=str(getattr(item, "id", "") or ""),
            role=role,
            text=raw_text,
        )
        if event is None:
            return
        last_activity_mono = time.monotonic()
        speaker = "Carer" if role == "user" else "Margaret"
        transcript_lines.append(f"{speaker}: {event['text']}")
        task = asyncio.create_task(publish_transcript(ctx.room, event))
        pending.add(task)
        task.add_done_callback(pending.discard)

        if role == "assistant":
            # Counts the opening greeting as turn 1 (max 25 assistant messages = greeting + 24 replies).
            tracker.turns += 1
            raw_metrics = getattr(item, "metrics", None)
            m: dict[str, Any] = raw_metrics if isinstance(raw_metrics, dict) else {}
            ttft_ms = _to_ms(m.get("llm_node_ttft"))
            ttfb_ms = _to_ms(m.get("tts_node_ttfb"))
            e2e_ms = _to_ms(m.get("e2e_latency"))
            breakdown = tracker.breakdown_usd()
            logger.info(
                "[LATENCY] turn=%d llm_node_ttft=%s tts_node_ttfb=%s e2e_latency=%s est_cost=$%.5f",
                tracker.turns,
                _ms(m.get("llm_node_ttft")),
                _ms(m.get("tts_node_ttfb")),
                _ms(m.get("e2e_latency")),
                breakdown["total"],
            )
            remaining_s = max(
                0,
                int(round(MAX_SESSION_SECONDS - (time.monotonic() - started_mono))),
            )
            metrics_event: MetricsEvent = {
                "type": "metrics",
                "llmProvider": active_llm,
                "ttsProvider": active_tts,
                "ttsFailover": tracker.tts_failovers > 0,
                "turn": tracker.turns,
                "ttftMs": ttft_ms,
                "ttfbMs": ttfb_ms,
                "e2eMs": e2e_ms,
                "costUsd": breakdown["total"],
                "costSttUsd": breakdown["stt"],
                "costLlmUsd": breakdown["gemini"] + breakdown["groq"],
                "costTtsUsd": breakdown["cartesia"] + breakdown["elevenlabs"],
                "remainingSeconds": remaining_s,
                "maxSessionSeconds": MAX_SESSION_SECONDS,
            }
            metrics_task = asyncio.create_task(publish_metrics(ctx.room, metrics_event))
            pending.add(metrics_task)
            metrics_task.add_done_callback(pending.discard)
            if tracker.turns >= MAX_TURNS_PER_SESSION:
                cap_task = asyncio.create_task(_send_feedback_and_close("max_turns_reached"))
                pending.add(cap_task)
                cap_task.add_done_callback(pending.discard)

    @ctx.room.on("data_received")
    def _on_data_received(packet: rtc.DataPacket) -> None:
        if packet.topic != FEEDBACK_REQUEST_TOPIC:
            return
        task = asyncio.create_task(_send_feedback_and_close("user_requested_feedback"))
        pending.add(task)
        task.add_done_callback(pending.discard)

    @ctx.room.on("participant_disconnected")
    def _on_participant_disconnected(p: rtc.RemoteParticipant) -> None:
        if p.identity == participant.identity:
            _request_shutdown("participant left the room")

    @ctx.room.on("disconnected")
    def _on_disconnected() -> None:
        shutdown_event.set()

    async def _enforce_caps() -> None:
        while not shutdown_event.is_set():
            await asyncio.sleep(2.0)
            now = time.monotonic()
            if (now - started_mono) >= MAX_SESSION_SECONDS:
                if any(line.startswith("Carer:") for line in transcript_lines):
                    await _send_feedback_and_close("max_session_duration_reached")
                else:
                    _request_shutdown("max_session_duration_reached", disconnect_room=True)
                return
            if (now - last_activity_mono) >= IDLE_TIMEOUT_SECONDS:
                if any(line.startswith("Carer:") for line in transcript_lines):
                    await _send_feedback_and_close("idle_timeout")
                else:
                    _request_shutdown("idle_timeout", disconnect_room=True)
                return

    logger.info(
        "Starting session room=%s participant=%s voice=%s llm_fallback=%s prompt=%s",
        ctx.room.name,
        participant.identity,
        voice,
        "groq" if settings.groq_api_key else "none",
        PROMPT_VERSION,
    )

    caps_task = asyncio.create_task(_enforce_caps())
    try:
        # Register handlers before start so the opening line is also mirrored to chat.
        await session.start(room=ctx.room, agent=agent)
        await session.say(GREETING, allow_interruptions=True)
        await shutdown_event.wait()
    finally:
        caps_task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        try:
            await feedback_llm.aclose()
        except Exception as exc:
            logger.debug("feedback_llm close skipped: %s", type(exc).__name__)


if __name__ == "__main__":
    cli.run_app(
        WorkerOptions(
            entrypoint_fnc=entrypoint,
            prewarm_fnc=prewarm,
            agent_name=AGENT_NAME,
        )
    )
