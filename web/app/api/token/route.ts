import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { AccessToken, RoomAgentDispatch, RoomConfiguration } from "livekit-server-sdk";
import { AGENT_NAME, isVoiceProvider, type VoiceProvider } from "@/lib/contract";
import {
  checkTokenRateLimit,
  extractClientIp,
  isBypassedIp,
  peekTokenRateLimit,
  SESSION_LIMIT_MAX,
  toSessionQuota,
  type SessionQuota,
} from "@/lib/rateLimit";

const TOKEN_TTL = "5m";
const MAX_BODY_BYTES = 1024;

// Block cross-site browser requests while allowing non-browser clients without Origin/Sec-Fetch-Site.
function isAllowedOrigin(req: NextRequest): boolean {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  const origin = req.headers.get("origin");
  if (!origin) {
    return true;
  }
  const expectedHost = (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))
    ?.split(",")[0]
    ?.trim();
  if (!expectedHost) {
    return false;
  }
  try {
    return new URL(origin).host === expectedHost;
  } catch {
    return false;
  }
}

function jsonError(
  message: string,
  status: number,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store", ...extraHeaders } }
  );
}

// Read-only quota check so the idle screen displays real server-side sessions used today.
export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!isAllowedOrigin(req)) {
    return jsonError("Forbidden origin.", 403);
  }
  const clientIp = extractClientIp(req.headers);
  const bypassed = isBypassedIp(clientIp, process.env.RATE_LIMIT_BYPASS_IPS);
  const quota: SessionQuota = bypassed
    ? toSessionQuota(
        { allowed: true, used: 0, remaining: SESSION_LIMIT_MAX, retryAfterSeconds: 0 },
        true
      )
    : toSessionQuota(await peekTokenRateLimit(clientIp), false);
  return NextResponse.json(quota, { headers: { "Cache-Control": "no-store" } });
}

// Mint a short-lived LiveKit join token for one student session.
export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isAllowedOrigin(req)) {
    return jsonError("Forbidden origin.", 403);
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return jsonError("Request body is too large.", 413);
    }
  }

  const clientIp = extractClientIp(req.headers);
  const bypassed = isBypassedIp(clientIp, process.env.RATE_LIMIT_BYPASS_IPS);
  let quota: SessionQuota;
  if (bypassed) {
    quota = toSessionQuota(
      { allowed: true, used: 0, remaining: SESSION_LIMIT_MAX, retryAfterSeconds: 0 },
      true
    );
  } else {
    const limit = await checkTokenRateLimit(clientIp);
    quota = toSessionQuota(limit, false);
    if (!limit.allowed) {
      return NextResponse.json(
        {
          error:
            "Too many sessions started recently. Please wait a few minutes and try again.",
          quota,
        },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(limit.retryAfterSeconds),
          },
        }
      );
    }
  }

  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const serverUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL?.trim();

  if (!apiKey || !apiSecret || !serverUrl) {
    console.error("[token] missing LiveKit environment configuration");
    return jsonError(
      "The voice room is temporarily unavailable. Please try again shortly.",
      503
    );
  }

  // Read the optional voice preference with a strict size cap; malformed or empty bodies use the default.
  let voice: VoiceProvider = "cartesia";
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return jsonError("Request body is too large.", 413);
    }
    if (rawBody.trim()) {
      const body: unknown = JSON.parse(rawBody);
      if (typeof body === "object" && body !== null && "voice" in body) {
        const requested = (body as { voice?: unknown }).voice;
        if (isVoiceProvider(requested)) {
          voice = requested;
        }
      }
    }
  } catch {
    // Fall back to the default voice.
  }

  const roomName = `margaret-${randomUUID().slice(0, 8)}`;
  const identity = `student-${randomUUID().slice(0, 8)}`;

  const token = new AccessToken(apiKey, apiSecret, {
    identity,
    name: "Student Carer",
    // The Python worker reads this to pick the TTS voice for the session.
    metadata: JSON.stringify({ voice }),
    ttl: TOKEN_TTL,
  });
  token.addGrant({
    roomJoin: true,
    room: roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  // Explicit dispatch ensures only the named Margaret worker joins this room.
  token.roomConfig = new RoomConfiguration({
    agents: [new RoomAgentDispatch({ agentName: AGENT_NAME })],
  });

  try {
    const jwt = await token.toJwt();
    return NextResponse.json(
      { token: jwt, serverUrl, roomName, voice, quota },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.error(`[token] failed to mint LiveKit token (${reason})`);
    return jsonError(
      "The voice room is temporarily unavailable. Please try again shortly.",
      500
    );
  }
}
