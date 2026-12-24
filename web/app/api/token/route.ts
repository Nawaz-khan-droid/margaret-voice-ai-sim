import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { AccessToken } from "livekit-server-sdk";
import { isVoiceProvider, type VoiceProvider } from "@/lib/contract";
import { checkTokenRateLimit, extractClientIp, isBypassedIp } from "@/lib/rateLimit";

const TOKEN_TTL = "15m";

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

// Mint a short-lived LiveKit join token for one student session.
export async function POST(req: NextRequest): Promise<NextResponse> {
  const clientIp = extractClientIp(req.headers);
  if (!isBypassedIp(clientIp, process.env.RATE_LIMIT_BYPASS_IPS)) {
    const limit = await checkTokenRateLimit(clientIp);
    if (!limit.allowed) {
      return jsonError(
        "Too many sessions started recently. Please wait a few minutes and try again.",
        429,
        { "Retry-After": String(limit.retryAfterSeconds) }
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

  // Read the optional voice preference; malformed or empty bodies use the default.
  let voice: VoiceProvider = "cartesia";
  try {
    const body: unknown = await req.json();
    if (typeof body === "object" && body !== null && "voice" in body) {
      const requested = (body as { voice?: unknown }).voice;
      if (isVoiceProvider(requested)) {
        voice = requested;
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

  try {
    const jwt = await token.toJwt();
    return NextResponse.json(
      { token: jwt, serverUrl, roomName, voice },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[token] failed to mint LiveKit token", error);
    return jsonError(
      "The voice room is temporarily unavailable. Please try again shortly.",
      500
    );
  }
}
