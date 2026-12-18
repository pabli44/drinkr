import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

type RateLimitResult = {
  success: boolean;
  limit?: number;
  remaining?: number;
  reset?: number;
  reason?: string;
};

let whatsappOrderLimiter: Ratelimit | null | undefined;

function getWhatsAppOrderLimiter(): Ratelimit | null {
  if (whatsappOrderLimiter !== undefined) return whatsappOrderLimiter;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    whatsappOrderLimiter = null;
    return whatsappOrderLimiter;
  }

  whatsappOrderLimiter = new Ratelimit({
    redis: new Redis({ url, token }),
    limiter: Ratelimit.slidingWindow(10, "10 m"),
    analytics: true,
    prefix: "drinkr:ratelimit:whatsapp-order",
  });

  return whatsappOrderLimiter;
}

export function getClientIp(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  return "unknown";
}

export async function limitWhatsAppOrder(ip: string): Promise<RateLimitResult> {
  const limiter = getWhatsAppOrderLimiter();
  if (!limiter) {
    return { success: true, reason: "not_configured" };
  }

  try {
    const result = await limiter.limit(ip);
    return {
      success: result.success,
      limit: result.limit,
      remaining: result.remaining,
      reset: result.reset,
      reason: result.reason,
    };
  } catch (error) {
    console.error("[rate-limit]", error);
    // Fail open to avoid blocking real orders when rate-limit infra is unavailable.
    return { success: true, reason: "error" };
  }
}
