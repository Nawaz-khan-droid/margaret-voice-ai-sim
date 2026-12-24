// IP rate limiter: 4 sessions per 24h (server-side UTC / Redis TTL, unaffected by
// client timezone). Uses Upstash Redis REST when UPSTASH_REDIS_REST_URL and
// UPSTASH_REDIS_REST_TOKEN are set (Vercel Marketplace); falls back to bounded
// in-memory state for local dev.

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

export function extractClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }
  return "local";
}

export function isBypassedIp(clientIp: string, allowlistEnv: string | undefined): boolean {
  if (!allowlistEnv) {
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
    const res = await fetch(`${base}/pipeline`, {
      method: "POST",
      headers,
      body: JSON.stringify([
        ["INCR", key],
        ["TTL", key],
      ]),
      cache: "no-store",
    });
    if (!res.ok) {
      return null;
    }
    const data = (await res.json()) as Array<{ result?: number }>;
    const count = Number(data[0]?.result ?? 0);
    let ttl = Number(data[1]?.result ?? -1);

    // Ensure every new or un-expired key gets a 24h server-side UTC TTL.
    if (count === 1 || ttl < 0) {
      await fetch(`${base}/expire/${encodeURIComponent(key)}/${DEFAULT_WINDOW_SECONDS}`, {
        method: "POST",
        headers,
        cache: "no-store",
      });
      ttl = DEFAULT_WINDOW_SECONDS;
    }

    if (count > DEFAULT_MAX_REQUESTS) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, ttl),
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, DEFAULT_MAX_REQUESTS - count),
      retryAfterSeconds: 0,
    };
  } catch {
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
