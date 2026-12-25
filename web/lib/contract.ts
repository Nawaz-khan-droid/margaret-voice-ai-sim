// Shared wire contract between the Python agent and the Next.js client.

export type VoiceProvider = "cartesia" | "elevenlabs";

export interface VoiceOption {
  id: VoiceProvider;
  name: string;
  description: string;
}

export const VOICES: readonly VoiceOption[] = [
  {
    id: "cartesia",
    name: "Tamsin",
    description: "Warm, unhurried default voice (Cartesia Sonic-3).",
  },
  {
    id: "elevenlabs",
    name: "Eleanor",
    description: "Gentle older-adult cadence (ElevenLabs Flash v2.5).",
  },
];

export function isVoiceProvider(value: unknown): value is VoiceProvider {
  return value === "cartesia" || value === "elevenlabs";
}

export const AGENT_NAME = "margaret";
export const TRANSCRIPT_TOPIC = "margaret.transcript";
export const METRICS_TOPIC = "margaret.metrics";
export const SUPPORT_TOPIC = "margaret.support";
export const FEEDBACK_TOPIC = "margaret.feedback";
export const FEEDBACK_REQUEST_TOPIC = "margaret.feedback.request";

export type TranscriptRole = "user" | "assistant";

export interface TranscriptEvent {
  type: "transcript";
  id: string;
  role: TranscriptRole;
  text: string;
}

export interface MetricsEvent {
  type: "metrics";
  llmProvider: string;
  ttsProvider: string;
  ttsFailover: boolean;
  turn: number;
  ttftMs: number | null;
  ttfbMs: number | null;
  e2eMs: number | null;
  costUsd: number;
  costSttUsd: number;
  costLlmUsd: number;
  costTtsUsd: number;
  remainingSeconds: number | null;
  maxSessionSeconds: number | null;
}

export interface SupportEvent {
  type: "support";
  message: string;
  reason: string;
}

export interface FeedbackEvent {
  type: "feedback";
  communication: string;
  consent: string;
  dignity: string;
  nextStep: string;
}

function asNullableNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function asCost(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function decodeJson(payload: Uint8Array): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(new TextDecoder().decode(payload));
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// Treat DataChannel packets as untrusted input and validate before rendering.
export function parseTranscriptEvent(payload: Uint8Array): TranscriptEvent | null {
  const event = decodeJson(payload);
  if (!event || event.type !== "transcript" || typeof event.id !== "string") {
    return null;
  }
  if (event.role !== "user" && event.role !== "assistant") {
    return null;
  }
  const text = asNonEmptyString(event.text);
  if (!text) {
    return null;
  }
  return { type: "transcript", id: event.id, role: event.role, text };
}

// Validate session telemetry packets defensively before displaying them.
export function parseMetricsEvent(payload: Uint8Array): MetricsEvent | null {
  const event = decodeJson(payload);
  if (!event || event.type !== "metrics") {
    return null;
  }
  if (
    typeof event.llmProvider !== "string" ||
    typeof event.ttsProvider !== "string" ||
    typeof event.ttsFailover !== "boolean" ||
    typeof event.turn !== "number" ||
    !Number.isFinite(event.turn)
  ) {
    return null;
  }
  const costUsd = asCost(event.costUsd);
  const costSttUsd = asCost(event.costSttUsd);
  const costLlmUsd = asCost(event.costLlmUsd);
  const costTtsUsd = asCost(event.costTtsUsd);
  if (costUsd === null || costSttUsd === null || costLlmUsd === null || costTtsUsd === null) {
    return null;
  }
  return {
    type: "metrics",
    llmProvider: event.llmProvider,
    ttsProvider: event.ttsProvider,
    ttsFailover: event.ttsFailover,
    turn: Math.round(event.turn),
    ttftMs: asNullableNonNegInt(event.ttftMs),
    ttfbMs: asNullableNonNegInt(event.ttfbMs),
    e2eMs: asNullableNonNegInt(event.e2eMs),
    costUsd,
    costSttUsd,
    costLlmUsd,
    costTtsUsd,
    remainingSeconds: asNullableNonNegInt(event.remainingSeconds),
    maxSessionSeconds: asNullableNonNegInt(event.maxSessionSeconds),
  };
}

export function parseSupportEvent(payload: Uint8Array): SupportEvent | null {
  const event = decodeJson(payload);
  if (!event || event.type !== "support") {
    return null;
  }
  const message = asNonEmptyString(event.message);
  if (!message) {
    return null;
  }
  return {
    type: "support",
    message,
    reason: typeof event.reason === "string" ? event.reason.trim() : "",
  };
}

export function parseFeedbackEvent(payload: Uint8Array): FeedbackEvent | null {
  const event = decodeJson(payload);
  if (!event || event.type !== "feedback") {
    return null;
  }
  const communication = asNonEmptyString(event.communication);
  const consent = asNonEmptyString(event.consent);
  const dignity = asNonEmptyString(event.dignity);
  const nextStep = asNonEmptyString(event.nextStep);
  if (!communication || !consent || !dignity || !nextStep) {
    return null;
  }
  return { type: "feedback", communication, consent, dignity, nextStep };
}
