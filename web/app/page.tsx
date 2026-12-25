"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { LiveKitRoom } from "@livekit/components-react";
import { HeartHandshake } from "lucide-react";
import { SessionView } from "@/components/SessionView";
import { SourceLink } from "@/components/SourceLink";
import { ThemeToggle } from "@/components/ThemeToggle";
import {
  VOICES,
  isVoiceProvider,
  type FeedbackEvent,
  type VoiceProvider,
} from "@/lib/contract";

type Phase = "idle" | "connecting" | "active";

interface ActiveConnection {
  token: string;
  serverUrl: string;
  voice: VoiceProvider;
}

interface QuotaInfo {
  used: number;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  bypassed: boolean;
}

interface TokenResponse {
  token?: string;
  serverUrl?: string;
  voice?: unknown;
  quota?: QuotaInfo;
  error?: string;
}

function isQuotaInfo(value: unknown): value is QuotaInfo {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const q = value as Record<string, unknown>;
  return (
    typeof q.used === "number" &&
    typeof q.limit === "number" &&
    typeof q.remaining === "number" &&
    typeof q.bypassed === "boolean"
  );
}

function FeedbackCard({
  feedback,
  onDismiss,
}: {
  feedback: FeedbackEvent;
  onDismiss: () => void;
}) {
  return (
    <section
      aria-label="Session feedback"
      className="mb-5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-sm sm:p-6"
    >
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[var(--text)]">Session feedback</h2>
        <button
          type="button"
          onClick={onDismiss}
          className="text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          Dismiss
        </button>
      </div>
      <dl className="space-y-3 text-sm leading-relaxed">
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Communication
          </dt>
          <dd className="mt-0.5 text-[var(--text)]">{feedback.communication}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Consent
          </dt>
          <dd className="mt-0.5 text-[var(--text)]">{feedback.consent}</dd>
        </div>
        <div>
          <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Dignity
          </dt>
          <dd className="mt-0.5 text-[var(--text)]">{feedback.dignity}</dd>
        </div>
        <div className="border-t border-[var(--border)] pt-3">
          <dt className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)]">
            Next time
          </dt>
          <dd className="mt-0.5 text-[var(--text)]">{feedback.nextStep}</dd>
        </div>
      </dl>
    </section>
  );
}

// Soft, zero-dependency start-listening chime (C5 -> E5) played via Web Audio API;
// closes the AudioContext after playback so no audio handle leaks.
function playStartListeningChime(): void {
  try {
    const AudioCtx = window.AudioContext;
    if (!AudioCtx) {
      return;
    }
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 523.25, start: 0, duration: 0.18 },
      { freq: 659.25, start: 0.09, duration: 0.24 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.18, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.duration + 0.02);
    }
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 520);
  } catch {
    // Audio feedback is purely decorative and must never block joining a session.
  }
}

export default function HomePage() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [voice, setVoice] = useState<VoiceProvider>("cartesia");
  const [consented, setConsented] = useState(false);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [connection, setConnection] = useState<ActiveConnection | null>(null);
  const [feedback, setFeedback] = useState<FeedbackEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshQuota = useCallback(async () => {
    try {
      const res = await fetch("/api/token", { method: "GET", cache: "no-store" });
      if (!res.ok) {
        return;
      }
      const data: unknown = await res.json();
      if (isQuotaInfo(data)) {
        setQuota(data);
      }
    } catch {
      // Omit the quota label rather than displaying a fake count if the check fails.
    }
  }, []);

  useEffect(() => {
    void refreshQuota();
  }, [refreshQuota]);

  // Check microphone permission first so denied/missing mics never consume a rate-limit slot.
  const startSession = useCallback(async () => {
    if (!consented) {
      return;
    }
    setError(null);
    setNotice(null);
    setFeedback(null);
    setPhase("connecting");

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError(
        "Your browser does not support microphone access. Please try a recent version of Chrome, Edge, or Safari."
      );
      setPhase("idle");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    } catch (micErr) {
      const errName = micErr instanceof Error ? micErr.name : "";
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        setError(
          "Microphone access is blocked. Allow microphone permission in your browser settings, then click Start session again."
        );
      } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        setError("No microphone was found. Connect a microphone and try again.");
      } else {
        setError(
          "Could not access your microphone. Check your device and browser permission, then try again."
        );
      }
      setPhase("idle");
      return;
    }

    try {
      const res = await fetch("/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voice }),
      });
      const data = (await res.json().catch(() => ({}))) as TokenResponse;
      if (isQuotaInfo(data.quota)) {
        setQuota(data.quota);
      }

      if (!res.ok || !data.token || !data.serverUrl) {
        throw new Error(
          data.error || "Unable to start the session just now. Please try again shortly."
        );
      }

      setConnection({
        token: data.token,
        serverUrl: data.serverUrl,
        voice: isVoiceProvider(data.voice) ? data.voice : voice,
      });
      playStartListeningChime();
      setPhase("active");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to start the session just now. Please try again shortly."
      );
      setPhase("idle");
    }
  }, [consented, voice]);

  // Returning to idle unmounts LiveKitRoom and releases the microphone.
  const handleDisconnected = useCallback(() => {
    setConnection(null);
    setPhase("idle");
    setNotice("Session ended. Start a new one whenever you are ready.");
    void refreshQuota();
  }, [refreshQuota]);

  const handleFeedback = useCallback((next: FeedbackEvent) => {
    setFeedback(next);
  }, []);

  // Keep onError stable so useLiveKitRoom does not re-trigger connect() on re-renders.
  const handleRoomError = useCallback((err: Error) => {
    console.error("[livekit] room error", err);
    setError(
      "We could not connect to the voice room. Check your microphone permission and network, then try again."
    );
  }, []);

  return (
    <main className="mx-auto flex min-h-screen w-full flex-col justify-center px-4 py-10 sm:px-6">
      <div
        className={`mx-auto w-full ${phase === "active" ? "max-w-5xl" : "max-w-xl"}`}
      >
        <header className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-badge-bg)] text-[var(--accent)]">
              <HeartHandshake className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">
                Margaret
              </h1>
              <p className="mt-0.5 text-sm text-[var(--text-muted)]">
                Aged-care communication practice
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <SourceLink />
            <ThemeToggle />
          </div>
        </header>

        {phase !== "active" && feedback && (
          <FeedbackCard feedback={feedback} onDismiss={() => setFeedback(null)} />
        )}

        {notice && !error && !feedback && (
          <p className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--text)]">
            {notice}
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mb-5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)]"
          >
            {error}
          </p>
        )}

        {(phase === "idle" || phase === "connecting") && (
          <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
            <h2 className="text-lg font-semibold tracking-tight text-[var(--text)]">
              Start a conversation with Margaret
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--text-muted)]">
              Margaret is 82, lives in residential care, and is reluctant to shower this
              morning. Practice consent, dignity, and gentle negotiation. She responds to
              how you speak to her, not just what you say.
            </p>

            <fieldset className="mt-6" disabled={phase === "connecting"}>
              <legend className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Margaret&apos;s voice (locked for the session)
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {VOICES.map((option) => {
                  const selected = voice === option.id;
                  return (
                    <label
                      key={option.id}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${
                        selected
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-subtle)]"
                      }`}
                    >
                      <input
                        type="radio"
                        name="voice"
                        value={option.id}
                        checked={selected}
                        disabled={phase === "connecting"}
                        onChange={() => setVoice(option.id)}
                        className="mt-1 h-4 w-4 accent-[var(--accent)]"
                      />
                      <span>
                        <span className="block text-sm font-semibold text-[var(--text)]">
                          {option.name}
                        </span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-muted)]">
                          {option.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <label className="mt-5 flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={consented}
                disabled={phase === "connecting"}
                onChange={(e) => setConsented(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
              />
              <span>
                We value your privacy and the privacy of those around you. Your live audio
                and transcript are processed temporarily only to run this practice session
                and generate feedback. Please avoid sharing real personal details. By
                continuing, you consent to this processing, and you can stop at any time.
              </span>
            </label>

            <button
              type="button"
              onClick={() => void startSession()}
              disabled={phase === "connecting" || !consented}
              className="mt-4 w-full rounded-xl bg-[var(--accent)] px-6 py-3.5 text-sm font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {phase === "connecting" ? "Connecting to Margaret..." : "Start session"}
            </button>

            {quota && (
              <p
                className={`mt-3 text-center text-xs tabular-nums ${
                  !quota.bypassed && quota.remaining === 0
                    ? "font-medium text-[var(--warning-text)]"
                    : "text-[var(--text-muted)]"
                }`}
              >
                {quota.bypassed
                  ? "Sessions today: unlimited (bypass IP)"
                  : quota.remaining === 0
                    ? `Sessions today: ${quota.used} of ${quota.limit} used (limit reached)`
                    : `Sessions today: ${quota.used} of ${quota.limit} used`}
              </p>
            )}
          </section>
        )}

        {phase !== "active" && (
          <nav
            aria-label="More about this project"
            className="mt-5 flex items-center justify-center gap-5 text-xs font-medium text-[var(--text-muted)]"
          >
            <Link
              href="/design-note"
              className="whitespace-nowrap transition hover:text-[var(--text)]"
            >
              Design Note
            </Link>
            <span aria-hidden="true" className="text-[var(--border-strong)]">
              ·
            </span>
            <Link
              href="/avatar-preview"
              className="whitespace-nowrap transition hover:text-[var(--text)]"
            >
              Avatar Preview
            </Link>
          </nav>
        )}

        {phase === "active" && connection && (
          <LiveKitRoom
            token={connection.token}
            serverUrl={connection.serverUrl}
            connect
            audio
            video={false}
            onDisconnected={handleDisconnected}
            onError={handleRoomError}
            className="w-full"
          >
            <SessionView voice={connection.voice} onFeedback={handleFeedback} />
          </LiveKitRoom>
        )}
      </div>
    </main>
  );
}
