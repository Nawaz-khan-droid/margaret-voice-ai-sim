"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarVisualizer,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  useConnectionState,
  useDataChannel,
  useRoomContext,
  useVoiceAssistant,
} from "@livekit/components-react";
import { ConnectionState, Track } from "livekit-client";
import {
  ChevronDown,
  HeartHandshake,
  LifeBuoy,
  Mic,
  MicOff,
  PhoneOff,
} from "lucide-react";
import {
  FEEDBACK_REQUEST_TOPIC,
  FEEDBACK_TOPIC,
  METRICS_TOPIC,
  parseFeedbackEvent,
  parseMetricsEvent,
  parseSupportEvent,
  parseTranscriptEvent,
  SUPPORT_TOPIC,
  TRANSCRIPT_TOPIC,
  VOICES,
  type FeedbackEvent,
  type MetricsEvent,
  type SupportEvent,
  type TranscriptEvent,
  type VoiceProvider,
} from "@/lib/contract";

const MAX_MESSAGES = 100;
const DEFAULT_SESSION_SECONDS = 300;
const LOW_TIME_WARNING_SECONDS = 30;
const FEEDBACK_TIMEOUT_MS = 12_000;
const FEEDBACK_DISCONNECT_FALLBACK_MS = 1_500;

const STATUS_TEXT: Record<string, string> = {
  connecting: "Connecting to the room...",
  initializing: "Waking Margaret...",
  "pre-connect-buffering": "Connecting to Margaret...",
  listening: "Listening - take your time.",
  thinking: "Margaret is thinking...",
  speaking: "Margaret is speaking...",
  idle: "Margaret is waiting for you.",
  failed: "The voice connection failed. End the session and try again.",
  disconnected: "Disconnected from the room.",
};

// Receive and validate finalized turns from the agent, keeping bounded history.
function useTranscriptMessages(): TranscriptEvent[] {
  const [messages, setMessages] = useState<TranscriptEvent[]>([]);
  const seenIds = useRef<Set<string>>(new Set());

  const handleMessage = useCallback((msg: { payload: Uint8Array }) => {
    const event = parseTranscriptEvent(msg.payload);
    if (!event || seenIds.current.has(event.id)) {
      return;
    }
    seenIds.current.add(event.id);
    setMessages((prev) =>
      prev.length >= MAX_MESSAGES
        ? [...prev.slice(prev.length - MAX_MESSAGES + 1), event]
        : [...prev, event]
    );
  }, []);

  useDataChannel(TRANSCRIPT_TOPIC, handleMessage);
  return messages;
}

function useSessionMetrics(): MetricsEvent | null {
  const [metrics, setMetrics] = useState<MetricsEvent | null>(null);

  const handleMessage = useCallback((msg: { payload: Uint8Array }) => {
    const event = parseMetricsEvent(msg.payload);
    if (event) {
      setMetrics(event);
    }
  }, []);

  useDataChannel(METRICS_TOPIC, handleMessage);
  return metrics;
}

function useSupportAlert(): SupportEvent | null {
  const [support, setSupport] = useState<SupportEvent | null>(null);

  const handleMessage = useCallback((msg: { payload: Uint8Array }) => {
    const event = parseSupportEvent(msg.payload);
    if (event) {
      setSupport(event);
    }
  }, []);

  useDataChannel(SUPPORT_TOPIC, handleMessage);
  return support;
}

function formatMs(ms: number | null): string {
  if (ms === null) {
    return "-";
  }
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function formatUsd(amount: number): string {
  return `$${amount.toFixed(amount < 0.01 ? 4 : 3)}`;
}

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

// Purely visual 5:00 countdown anchored to the worker's remainingSeconds on each
// margaret.metrics update; the worker remains the sole source of truth for shutdown.
function useSyncedSessionCountdown(
  metrics: MetricsEvent | null,
  active: boolean,
  frozen: boolean
): number | null {
  const [deadlineMs, setDeadlineMs] = useState<number | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  useEffect(() => {
    if (metrics?.remainingSeconds !== null && metrics?.remainingSeconds !== undefined) {
      const nextDeadline = Date.now() + metrics.remainingSeconds * 1000;
      setDeadlineMs(nextDeadline);
      setRemainingSeconds(Math.max(0, Math.round(metrics.remainingSeconds)));
    }
  }, [metrics?.turn, metrics?.remainingSeconds]);

  useEffect(() => {
    if (active && deadlineMs === null) {
      const initialSeconds = metrics?.maxSessionSeconds ?? DEFAULT_SESSION_SECONDS;
      setDeadlineMs(Date.now() + initialSeconds * 1000);
      setRemainingSeconds(initialSeconds);
    }
  }, [active, deadlineMs, metrics?.maxSessionSeconds]);

  useEffect(() => {
    if (deadlineMs === null || frozen) {
      return;
    }
    const tick = () => {
      setRemainingSeconds(Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000)));
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [deadlineMs, frozen]);

  return remainingSeconds;
}

function SessionMetricsPill({ metrics }: { metrics: MetricsEvent }) {
  const [open, setOpen] = useState(false);
  const pillLatency = formatMs(metrics.e2eMs ?? metrics.ttfbMs);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium tabular-nums text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text)]"
      >
        <span>{pillLatency}</span>
        <span aria-hidden="true" className="text-[var(--border-strong)]">
          /
        </span>
        <span>{formatUsd(metrics.costUsd)}</span>
        <ChevronDown
          className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="region"
          aria-label="Session latency and cost estimate"
          className="absolute right-0 top-full z-20 mt-2 w-60 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-xs shadow-sm"
        >
          <div className="mb-2 flex items-center justify-between border-b border-[var(--border)] pb-2">
            <span className="font-semibold text-[var(--text)]">Session estimate</span>
            <span className="tabular-nums text-[var(--text-muted)]">Turn {metrics.turn}</span>
          </div>

          <dl className="space-y-1.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">LLM TTFT</dt>
              <dd className="font-medium text-[var(--text)]">{formatMs(metrics.ttftMs)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">TTS TTFB</dt>
              <dd className="font-medium text-[var(--text)]">{formatMs(metrics.ttfbMs)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">End-to-end</dt>
              <dd className="font-medium text-[var(--text)]">{formatMs(metrics.e2eMs)}</dd>
            </div>
          </dl>

          <dl className="mt-2.5 space-y-1.5 border-t border-[var(--border)] pt-2.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">STT (Deepgram)</dt>
              <dd className="text-[var(--text)]">{formatUsd(metrics.costSttUsd)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">LLM ({metrics.llmProvider})</dt>
              <dd className="text-[var(--text)]">{formatUsd(metrics.costLlmUsd)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-[var(--text-muted)]">TTS ({metrics.ttsProvider})</dt>
              <dd className="text-[var(--text)]">{formatUsd(metrics.costTtsUsd)}</dd>
            </div>
            <div className="flex justify-between gap-2 border-t border-[var(--border)] pt-1.5 font-semibold">
              <dt className="text-[var(--text)]">Est. total</dt>
              <dd className="text-[var(--text)]">{formatUsd(metrics.costUsd)}</dd>
            </div>
          </dl>

          {metrics.ttsFailover && (
            <p className="mt-2.5 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-2 py-1.5 text-[11px] leading-snug text-[var(--warning-text)]">
              Primary voice unavailable; using {metrics.ttsProvider} fallback.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function MessageBubble({ message }: { message: TranscriptEvent }) {
  const isUser = message.role === "user";
  return (
    <div data-role={message.role} className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[88%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
          isUser
            ? "rounded-br-md bg-[var(--accent)] text-[var(--accent-fg)]"
            : "rounded-bl-md border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--text)]"
        }`}
      >
        <p
          className={`mb-0.5 text-[10px] font-semibold uppercase tracking-wider ${
            isUser ? "text-[var(--accent-fg-muted)]" : "text-[var(--text-muted)]"
          }`}
        >
          {isUser ? "You" : "Margaret"}
        </p>
        <p className="whitespace-pre-wrap break-words">{message.text}</p>
      </div>
    </div>
  );
}

// Live call panel and turn-by-turn conversation preview inside a LiveKitRoom.
export function SessionView({
  voice,
  onFeedback,
}: {
  voice: VoiceProvider;
  onFeedback: (feedback: FeedbackEvent) => void;
}) {
  const room = useRoomContext();
  const roomState = useConnectionState();
  const { agent, state, audioTrack } = useVoiceAssistant();
  const messages = useTranscriptMessages();
  const metrics = useSessionMetrics();
  const supportAlert = useSupportAlert();
  const [micEnabled, setMicEnabled] = useState(true);
  const [micError, setMicError] = useState<string | null>(null);
  const [wasAgentReady, setWasAgentReady] = useState(false);
  const [endingForFeedback, setEndingForFeedback] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const endTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Ref keeps handleFeedbackMessage reading latest state without re-subscribing useDataChannel.
  const endingForFeedbackRef = useRef(false);

  useEffect(() => {
    endingForFeedbackRef.current = endingForFeedback;
  }, [endingForFeedback]);

  const handleFeedbackMessage = useCallback(
    (msg: { payload: Uint8Array }) => {
      const event = parseFeedbackEvent(msg.payload);
      if (!event) {
        return;
      }
      if (endTimeoutRef.current) {
        clearTimeout(endTimeoutRef.current);
        endTimeoutRef.current = null;
      }
      onFeedback(event);
      // Fallback disconnect if the worker's disconnect packet is delayed or dropped.
      if (endingForFeedbackRef.current) {
        endTimeoutRef.current = setTimeout(() => {
          void room.disconnect();
        }, FEEDBACK_DISCONNECT_FALLBACK_MS);
      }
    },
    [onFeedback, room]
  );

  useDataChannel(FEEDBACK_TOPIC, handleFeedbackMessage);

  const voiceName = VOICES.find((option) => option.id === voice)?.name ?? "Tamsin";
  const agentReady =
    state === "listening" || state === "thinking" || state === "speaking" || state === "idle";
  const agentLeftAfterReady =
    wasAgentReady && !agent && roomState === ConnectionState.Connected;
  const remainingSeconds = useSyncedSessionCountdown(
    metrics,
    agentReady,
    agentLeftAfterReady || endingForFeedback || roomState === ConnectionState.Disconnected
  );

  useEffect(() => {
    if (agentReady) {
      setWasAgentReady(true);
    }
  }, [agentReady]);

  // If the worker shuts down (e.g. idle timeout or 5-min cap), disconnect cleanly.
  useEffect(() => {
    if (agentLeftAfterReady) {
      void room.disconnect();
    }
  }, [agentLeftAfterReady, room]);

  useEffect(() => {
    return () => {
      if (endTimeoutRef.current) {
        clearTimeout(endTimeoutRef.current);
      }
    };
  }, []);

  const hasStudentTurn = messages.some((m) => m.role === "user");

  const handleEndSession = useCallback(async () => {
    if (endingForFeedback) {
      return;
    }
    if (!hasStudentTurn || roomState !== ConnectionState.Connected) {
      await room.disconnect();
      return;
    }
    setEndingForFeedback(true);
    try {
      const payload = new TextEncoder().encode(JSON.stringify({ type: "request_feedback" }));
      await room.localParticipant.publishData(payload, {
        reliable: true,
        topic: FEEDBACK_REQUEST_TOPIC,
      });
    } catch {
      await room.disconnect();
      return;
    }
    // Never leave the student stuck if the worker cannot reply in time.
    endTimeoutRef.current = setTimeout(() => {
      void room.disconnect();
    }, FEEDBACK_TIMEOUT_MS);
  }, [endingForFeedback, hasStudentTurn, room, roomState]);

  const statusText = supportAlert
    ? "Practice session paused for your wellbeing."
    : endingForFeedback
      ? "Preparing short feedback..."
      : agentLeftAfterReady
        ? "Session ended."
        : roomState === ConnectionState.Connected && state === "connecting"
          ? "Waiting for Margaret..."
          : (STATUS_TEXT[state] ?? "Connecting to Margaret...");
  const connectionLabel = supportAlert
    ? "Paused"
    : state === "failed"
      ? "Connection issue"
      : agentReady
        ? "Live"
        : agentLeftAfterReady
          ? "Ended"
          : "Connecting";
  const dotClass = supportAlert
    ? "bg-amber-600"
    : state === "failed" || state === "disconnected" || agentLeftAfterReady
      ? "bg-red-500"
      : agentReady
        ? "bg-emerald-500"
        : "animate-pulse bg-amber-500";

  // Keep the newest turn visible without changing scroll position elsewhere.
  useEffect(() => {
    const list = scrollRef.current;
    if (list) {
      list.scrollTop = list.scrollHeight;
    }
  }, [messages]);

  return (
    <>
      <RoomAudioRenderer />
      {supportAlert && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-3 rounded-2xl border border-[var(--warning-border)] bg-[var(--warning-bg)] px-5 py-4 text-sm leading-relaxed text-[var(--warning-text)]"
        >
          <LifeBuoy className="mt-0.5 h-5 w-5 shrink-0 text-[var(--warning-text)]" aria-hidden="true" />
          <div>
            <p className="font-semibold">Support pause</p>
            <p className="mt-0.5">{supportAlert.message}</p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <section className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-muted)]">
                <span className={`h-2 w-2 rounded-full ${dotClass}`} aria-hidden="true" />
                {connectionLabel}
              </span>
              {remainingSeconds !== null && (
                <span
                  aria-label="Time remaining in session"
                  title="Visual countdown synced to the worker's 5-minute session cap"
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                    remainingSeconds <= LOW_TIME_WARNING_SECONDS
                      ? "border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-text)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)]"
                  }`}
                >
                  {formatCountdown(remainingSeconds)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs text-[var(--text-muted)]">Voice: {voiceName}</span>
              {metrics && <SessionMetricsPill metrics={metrics} />}
            </div>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center py-10 text-center">
            <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-[var(--accent-badge-bg)] text-[var(--accent)]">
              <HeartHandshake className="h-8 w-8" aria-hidden="true" />
            </div>
            <h2 className="text-lg font-semibold text-[var(--text)]">Margaret</h2>
            <p
              className="mt-1 min-h-10 max-w-xs text-sm text-[var(--text-muted)]"
              role="status"
              aria-live="polite"
            >
              {statusText}
            </p>
            <div className="mt-6 flex h-16 items-center justify-center">
              <BarVisualizer
                state={state}
                track={audioTrack}
                barCount={7}
                className="h-16 w-44"
              />
            </div>
          </div>

          <StartAudio
            label="Enable Margaret's audio"
            className="mb-3 w-full rounded-xl border border-[var(--warning-border)] bg-[var(--warning-bg)] px-4 py-2.5 text-sm font-medium text-[var(--warning-text)] transition hover:bg-[var(--warning-bg-hover)]"
          />

          {micError && (
            <p role="alert" className="mb-3 text-center text-xs text-[var(--danger-text)]">
              {micError}
            </p>
          )}

          <div className="flex items-center justify-center gap-3">
            <TrackToggle
              source={Track.Source.Microphone}
              showIcon={false}
              initialState={true}
              disabled={endingForFeedback || Boolean(supportAlert)}
              onChange={(enabled) => setMicEnabled(enabled)}
              onDeviceError={() =>
                setMicError(
                  "Microphone access failed. Check your browser's microphone permission and try again."
                )
              }
              className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                micEnabled
                  ? "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--surface-subtle)]"
                  : "border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-text)] hover:bg-[var(--warning-bg-hover)]"
              }`}
            >
              {micEnabled ? (
                <Mic className="h-4 w-4" aria-hidden="true" />
              ) : (
                <MicOff className="h-4 w-4" aria-hidden="true" />
              )}
              {micEnabled ? "Mute mic" : "Unmute mic"}
            </TrackToggle>

            <button
              type="button"
              disabled={endingForFeedback}
              onClick={() => void handleEndSession()}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--end-btn-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--end-btn-fg)] transition hover:bg-[var(--end-btn-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <PhoneOff className="h-4 w-4" aria-hidden="true" />
              {endingForFeedback ? "Preparing feedback..." : "End session"}
            </button>
          </div>
          <p className="mt-3 text-center text-xs text-[var(--text-muted)]" aria-live="polite">
            {supportAlert
              ? "Click End session whenever you are ready."
              : micEnabled
                ? "Your microphone is on."
                : "Your microphone is muted. Unmute when you are ready to speak."}
          </p>
        </section>

        <section className="flex flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm">
          <header className="flex items-baseline justify-between border-b border-[var(--border)] px-5 py-4">
            <h2 className="text-sm font-semibold text-[var(--text)]">Conversation</h2>
            <span className="text-xs text-[var(--text-muted)]">Turn-by-turn preview</span>
          </header>
          <div
            ref={scrollRef}
            className="h-[420px] space-y-3 overflow-y-auto px-5 py-4"
            aria-live="polite"
            aria-label="Turn-by-turn conversation preview"
          >
            {messages.length === 0 ? (
              <p className="flex h-full items-center justify-center px-6 text-center text-sm leading-relaxed text-[var(--text-muted)]">
                Margaret will greet you when she joins. Your words and her replies will
                appear here, turn by turn.
              </p>
            ) : (
              messages.map((message) => <MessageBubble key={message.id} message={message} />)
            )}
          </div>
        </section>
      </div>
    </>
  );
}
