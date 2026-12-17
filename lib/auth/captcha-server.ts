import { TURNSTILE_ORIGIN, isCaptchaAuthEnabled } from "./captcha.ts";
import { hasSameOrigin } from "./request.ts";

/**
 * The shared front half of the portal's captcha'd auth routes (app/api/auth/{signup,resend,recover}):
 * flag, same-origin, per-IP limit, JSON body, Turnstile verdict. Only POST handlers call it; pages and
 * crawlers never reach it.
 */

export type AuthRouteKind = "signup" | "resend" | "recover";

/** Requests per IP per 10 minutes, per route. A person retrying a typo stays well under. */
export const AUTH_ROUTE_LIMITS: Record<AuthRouteKind, number> = {
  signup: 5,
  resend: 5,
  recover: 5,
};

const WINDOW_MS = 10 * 60 * 1000;

type Window = { start: number; hits: number };
const windows = new Map<string, Window>();

/**
 * Fixed 10-minute window per route and IP, in this instance's memory. The portal has no database of its
 * own, so this is per serverless instance: it stops one client hammering one instance, not a spread-out
 * flood. The shared per-IP limit is the Vercel Firewall rule in docs/auth-hardening.md.
 *
 * Returns 0 when the request may go on, otherwise the seconds until the window resets.
 */
export function takeAuthRouteSlot(kind: AuthRouteKind, ip: string, now = Date.now()): number {
  const key = `${kind}|${ip}`;
  let window = windows.get(key);
  if (!window || now - window.start >= WINDOW_MS) {
    window = { start: now, hits: 0 };
    windows.set(key, window);
  }
  if (window.hits >= AUTH_ROUTE_LIMITS[kind]) {
    return Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000));
  }
  window.hits += 1;
  if (windows.size > 5000) {
    for (const [k, w] of windows) if (now - w.start >= WINDOW_MS) windows.delete(k);
  }
  return 0;
}

/** Test hook: forget every window. */
export function resetAuthRouteSlots(): void {
  windows.clear();
}

/** The visitor's IP as Vercel reports it; "unknown" (one shared bucket) when unreadable. */
export function visitorIp(request: Request): string {
  const raw =
    request.headers.get("x-vercel-forwarded-for") ??
    request.headers.get("x-forwarded-for") ??
    "";
  const ip = raw.split(",")[0]?.trim() ?? "";
  return /^[0-9a-fA-F:.]{2,45}$/.test(ip) ? ip : "unknown";
}

export type CaptchaVerdict = "ok" | "missing" | "invalid" | "unconfigured" | "unavailable";

/**
 * Checks a Turnstile token with Cloudflare. Tokens are single-use; this is the only place a token is
 * spent (Supabase never sees it). No TURNSTILE_SECRET_KEY means "unconfigured", which callers refuse.
 */
export async function verifyTurnstileToken(
  token: unknown,
  ip: string,
  doFetch: typeof fetch = fetch,
): Promise<CaptchaVerdict> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return "unconfigured";
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return "missing";
  const form = new URLSearchParams({ secret, response: token });
  if (ip !== "unknown") form.set("remoteip", ip);
  try {
    const response = await doFetch(`${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return "unavailable";
    const json = (await response.json()) as { success?: unknown };
    return json.success === true ? "ok" : "invalid";
  } catch {
    return "unavailable";
  }
}

const NO_STORE = { "Cache-Control": "private, no-store" };

/** The error body every route uses: the client turns it back into an AuthApiError (lib/auth/auth-route-client.ts). */
export function authRouteError(status: number, code: string, headers?: HeadersInit): Response {
  const merged = new Headers(headers);
  merged.set("Cache-Control", NO_STORE["Cache-Control"]);
  return Response.json({ ok: false, error: { status, code } }, { status, headers: merged });
}

export type GuardedRequest = { body: Record<string, unknown>; ip: string; origin: string };

/**
 * Everything a captcha'd auth route must pass before it may call Supabase, cheapest first. Returns the
 * parsed body, or the Response to send back.
 */
export async function guardAuthRoute(
  request: Request,
  kind: AuthRouteKind,
  doFetch: typeof fetch = fetch,
): Promise<GuardedRequest | Response> {
  // Flag off: the forms call Supabase directly, as before; this route does not exist.
  if (!isCaptchaAuthEnabled()) return authRouteError(404, "not_found");
  if (!hasSameOrigin(request)) return authRouteError(403, "invalid_origin");

  const ip = visitorIp(request);
  const retryAfter = takeAuthRouteSlot(kind, ip);
  if (retryAfter > 0) {
    // The code the forms already map to "Too many attempts. Wait a few minutes and try again."
    return authRouteError(429, "over_request_rate_limit", { "Retry-After": String(retryAfter) });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    return authRouteError(400, "invalid_request");
  }

  const verdict = await verifyTurnstileToken(body.captchaToken, ip, doFetch);
  if (verdict === "unconfigured" || verdict === "unavailable") {
    console.error(`[auth-${kind}] captcha check ${verdict}; refusing`);
    return authRouteError(503, "captcha_unavailable");
  }
  if (verdict !== "ok") return authRouteError(400, "captcha_failed");

  return { body, ip, origin: new URL(request.url).origin };
}

export function stringField(body: Record<string, unknown>, name: string, max = 320): string {
  const value = body[name];
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
