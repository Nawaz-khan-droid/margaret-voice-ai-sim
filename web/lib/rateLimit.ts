import { isIP } from "node:net";

// IP rate limiter: 4 sessions per 24h (server-side UTC / Redis TTL, unaffected by
// client timezone). Uses Upstash Redis REST (atomic Lua eval) when
// UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set (Vercel Marketplace);
// falls back (fail-open with warning) to bounded in-memory state if unset or unavailable.

interface RateLimitEntry {
  timestamps: number[];
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours (4 sessions of up to 5 min each)
const DEFAULT_WINDOW_SECONDS = Math.floor(DEFAULT_WINDOW_MS / 1000);
const DEFAULT_MAX_REQUESTS = 4;
const MAX_TRACKED_IPS = 2000;
const UPSTASH_TIMEOUT_MS = 2500;
// Single Redis Lua eval keeps INCR + conditional EXPIRE atomic so a crash cannot leave TTL = -1.
const UPSTASH_ATOMIC_INCR_LUA =
  "local c = redis.call('INCR', KEYS[1]); " +
  "if c == 1 or redis.call('TTL', KEYS[1]) < 0 then " +
  "redis.call('EXPIRE', KEYS[1], ARGV[1]); end; " +
  "return {c, redis.call('TTL', KEYS[1])}";

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, RateLimitEntry>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = DEFAULT_MAX_REQUESTS, windowMs = DEFAULT_WINDOW_MS) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const existing = this.hits.get(key);
    const active = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, { timestamps: active });
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    active.push(now);
    this.hits.set(key, { timestamps: active });

    // Bound memory growth if many unique IPs hit the endpoint.
    if (this.hits.size > MAX_TRACKED_IPS) {
      for (const [ip, entry] of this.hits) {
        if (entry.timestamps.every((t) => t <= cutoff)) {
          this.hits.delete(ip);
        }
      }
      if (this.hits.size > MAX_TRACKED_IPS) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey !== undefined) {
          this.hits.delete(oldestKey);
        }
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0,
    };
  }
}

function normalizeIp(candidate: string | null | undefined): string | null {
  const trimmed = candidate?.trim();
  if (!trimmed || trimmed.length > 45) {
    return null;
  }
  return isIP(trimmed) !== 0 ? trimmed : null;
}

// Prefer platform-overwritten headers and validate IP syntax so callers cannot inject arbitrary Redis keys.
export function extractClientIp(headers: Headers): string {
  const vercelForwarded = headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = normalizeIp(vercelForwarded.split(",")[0]);
    if (first) {
      return first;
    }
  }
  const realIp = normalizeIp(headers.get("x-real-ip"));
  if (realIp) {
    return realIp;
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = normalizeIp(forwarded.split(",")[0]);
    if (first) {
      return first;
    }
  }
  return "local";
}

export function isBypassedIp(clientIp: string, allowlistEnv: string | undefined): boolean {
  if (!allowlistEnv || clientIp === "local") {
    return false;
  }
  const allowed = allowlistEnv
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return allowed.includes(clientIp);
}

export const tokenRateLimiter = new SlidingWindowRateLimiter();

async function checkUpstashLimit(
  ip: string,
  redisUrl: string,
  redisToken: string
): Promise<RateLimitResult | null> {
  const key = `margaret:rl:${ip}`;
  const base = redisUrl.replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${redisToken}`,
    "Content-Type": "application/json",
  };

  try {
    const res = await fetch(`${base}/eval`, {
      method: "POST",
      headers,
      body: JSON.stringify([UPSTASH_ATOMIC_INCR_LUA, "1", key, String(DEFAULT_WINDOW_SECONDS)]),
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(
        `[rateLimit] Upstash returned HTTP ${res.status}; failing open to in-memory limiter`
      );
      return null;
    }
    const data = (await res.json()) as { result?: unknown; error?: unknown };
    if (!Array.isArray(data.result) || data.result.length < 2) {
      console.warn(
        "[rateLimit] Upstash returned unexpected payload; failing open to in-memory limiter"
      );
      return null;
    }
    const count = Number(data.result[0]);
    const ttl = Number(data.result[1]);
    if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
      console.warn(
        "[rateLimit] Upstash returned non-numeric counters; failing open to in-memory limiter"
      );
      return null;
    }

    if (count > DEFAULT_MAX_REQUESTS) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, ttl > 0 ? Math.ceil(ttl) : DEFAULT_WINDOW_SECONDS),
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, DEFAULT_MAX_REQUESTS - count),
      retryAfterSeconds: 0,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.warn(
      `[rateLimit] Upstash request failed (${reason}); failing open to in-memory limiter`
    );
    return null;
  }
}

export async function checkTokenRateLimit(ip: string): Promise<RateLimitResult> {
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (redisUrl && redisToken) {
    const redisResult = await checkUpstashLimit(ip, redisUrl, redisToken);
    if (redisResult) {
      return redisResult;
    }
  }
  return tokenRateLimiter.check(ip);
}
