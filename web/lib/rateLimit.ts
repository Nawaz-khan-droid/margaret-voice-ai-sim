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
  used: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SessionQuota {
  used: number;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  bypassed: boolean;
}

const DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours (4 sessions of up to 5 min each)
const DEFAULT_WINDOW_SECONDS = Math.floor(DEFAULT_WINDOW_MS / 1000);
export const SESSION_LIMIT_MAX = 4;
const DEFAULT_MAX_REQUESTS = SESSION_LIMIT_MAX;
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

  peek(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const existing = this.hits.get(key);
    const active = existing ? existing.timestamps.filter((t) => t > cutoff) : [];
    const used = Math.min(active.length, this.maxRequests);
    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, used, remaining: 0, retryAfterSeconds };
    }
    return {
      allowed: true,
      used,
      remaining: Math.max(0, this.maxRequests - used),
      retryAfterSeconds: 0,
    };
  }

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    const existing = this.hits.get(key);
    const active = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, { timestamps: active });
      return { allowed: false, used: this.maxRequests, remaining: 0, retryAfterSeconds };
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
      used: active.length,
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
    // Upstash REST command-array format posts ["EVAL", script, numkeys, key, ttl] to the root URL.
    const res = await fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify([
        "EVAL",
        UPSTASH_ATOMIC_INCR_LUA,
        "1",
        key,
        String(DEFAULT_WINDOW_SECONDS),
      ]),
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
    if (data.error) {
      console.warn("[rateLimit] Upstash EVAL returned an error; failing open to in-memory limiter");
      return null;
    }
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
        used: DEFAULT_MAX_REQUESTS,
        remaining: 0,
        retryAfterSeconds: Math.max(1, ttl > 0 ? Math.ceil(ttl) : DEFAULT_WINDOW_SECONDS),
      };
    }
    return {
      allowed: true,
      used: Math.max(0, Math.min(DEFAULT_MAX_REQUESTS, count)),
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

async function peekUpstashLimit(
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
    const res = await fetch(`${base}/pipeline`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        ["GET", key],
        ["TTL", key],
      ]),
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(
        `[rateLimit] Upstash peek returned HTTP ${res.status}; falling back to in-memory limiter`
      );
      return null;
    }
    const data = (await res.json()) as Array<{ result?: unknown }>;
    if (!Array.isArray(data) || data.length < 2) {
      return null;
    }
    const rawCount = data[0]?.result;
    const count = rawCount === null || rawCount === undefined ? 0 : Number(rawCount);
    const ttl = Number(data[1]?.result ?? -1);
    if (!Number.isFinite(count) || !Number.isFinite(ttl)) {
      return null;
    }
    const used = Math.max(0, Math.min(DEFAULT_MAX_REQUESTS, Math.floor(count)));
    if (count >= DEFAULT_MAX_REQUESTS) {
      return {
        allowed: false,
        used,
        remaining: 0,
        retryAfterSeconds: Math.max(1, ttl > 0 ? Math.ceil(ttl) : DEFAULT_WINDOW_SECONDS),
      };
    }
    return {
      allowed: true,
      used,
      remaining: Math.max(0, DEFAULT_MAX_REQUESTS - used),
      retryAfterSeconds: 0,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.warn(
      `[rateLimit] Upstash peek failed (${reason}); falling back to in-memory limiter`
    );
    return null;
  }
}

function getUpstashRestConfig(): { url: string; token: string } | null {
  // Vercel's Upstash KV integration injects KV_REST_API_*; standalone Upstash uses UPSTASH_REDIS_REST_*.
  const url = (
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    ""
  );
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    ""
  );
  return url && token ? { url, token } : null;
}

export async function peekTokenRateLimit(ip: string): Promise<RateLimitResult> {
  const cfg = getUpstashRestConfig();
  if (cfg) {
    const redisResult = await peekUpstashLimit(ip, cfg.url, cfg.token);
    if (redisResult) {
      return redisResult;
    }
  }
  return tokenRateLimiter.peek(ip);
}

export function toSessionQuota(result: RateLimitResult, bypassed = false): SessionQuota {
  if (bypassed) {
    return {
      used: 0,
      limit: DEFAULT_MAX_REQUESTS,
      remaining: DEFAULT_MAX_REQUESTS,
      retryAfterSeconds: 0,
      bypassed: true,
    };
  }
  return {
    used: result.used,
    limit: DEFAULT_MAX_REQUESTS,
    remaining: result.remaining,
    retryAfterSeconds: result.retryAfterSeconds,
    bypassed: false,
  };
}

export async function checkTokenRateLimit(ip: string): Promise<RateLimitResult> {
  const cfg = getUpstashRestConfig();
  if (cfg) {
    const redisResult = await checkUpstashLimit(ip, cfg.url, cfg.token);
    if (redisResult) {
      return redisResult;
    }
  }
  return tokenRateLimiter.check(ip);
}
