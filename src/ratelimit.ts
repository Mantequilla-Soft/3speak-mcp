import type { Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";

// Behind Cloudflare -> nginx, req.ip is a Cloudflare edge address. Key on the
// visitor address Cloudflare reports instead, so limits are per visitor.
export function clientIp(req: Request): string {
  const cf = req.headers["cf-connecting-ip"];
  return (typeof cf === "string" && cf) || req.ip || "unknown";
}

export function limiter(windowMs: number, limit: number) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  });
}

/** For the SDK's OAuth routers, which take express-rate-limit options. */
export const rateLimitKey = { keyGenerator: (req: Request) => ipKeyGenerator(clientIp(req)) };
