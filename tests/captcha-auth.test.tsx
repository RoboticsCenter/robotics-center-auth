import { readFileSync, readdirSync } from "node:fs";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AuthApiError } from "@supabase/supabase-js";

/**
 * CAPTCHA_AUTH_ENABLED (lib/auth/captcha.ts). tests/goldens/captcha-off/ was rendered from origin/main
 * BEFORE this code existed: the forms and the security headers must stay byte-identical with the flag off.
 */

const mocks = vi.hoisted(() => ({
  auth: {
    signUp: vi.fn(),
    resend: vi.fn(),
    resetPasswordForEmail: vi.fn(),
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async (headers?: Headers) => {
    headers?.set("x-supabase-cache", "set-by-client");
    return { auth: mocks.auth };
  }),
}));

import { renderAuthForms } from "./helpers-auth-forms-render";
import HomePage from "@/app/page";
import ForgotPasswordPage from "@/app/forgot-password/page";
import { POST as signupPOST } from "@/app/api/auth/signup/route";
import { POST as resendPOST } from "@/app/api/auth/resend/route";
import { POST as recoverPOST } from "@/app/api/auth/recover/route";
import { AUTH_ROUTE_LIMITS, resetAuthRouteSlots } from "@/lib/auth/captcha-server";
import { postAuthRoute } from "@/lib/auth/auth-route-client";

const GOLDENS = new URL("./goldens/captcha-off/", import.meta.url);
const golden = (name: string) => readFileSync(new URL(name, GOLDENS), "utf8");
const SITE_KEY = "1x00000000000000000000AA";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

function flagOn(secret: string | null = "test-secret") {
  vi.stubEnv("CAPTCHA_AUTH_ENABLED", "true");
  vi.stubEnv("TURNSTILE_SITE_KEY", SITE_KEY);
  if (secret === null) vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  else vi.stubEnv("TURNSTILE_SECRET_KEY", secret);
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("CAPTCHA_AUTH_ENABLED", "");
  vi.stubEnv("TURNSTILE_SITE_KEY", SITE_KEY);
  resetAuthRouteSlots();
  for (const fn of Object.values(mocks.auth)) fn.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("flag off: nothing changes", () => {
  test("every form renders byte-for-byte what it did before", () => {
    const rendered = renderAuthForms();
    const files = readdirSync(GOLDENS).filter((f) => f.endsWith(".html"));
    expect(files.map((f) => f.replace(/\.html$/, "")).sort()).toEqual(Object.keys(rendered).sort());
    for (const [name, html] of Object.entries(rendered)) expect(html + "\n").toBe(golden(`${name}.html`));
  });

  test("pages pass no captcha prop at all (a site key alone turns nothing on)", async () => {
    const home = (await HomePage({ searchParams: Promise.resolve({ mode: "signup" }) })) as ReactElement<Record<string, unknown>>;
    expect("captcha" in home.props).toBe(false);
    const forgot = (await ForgotPasswordPage({ searchParams: Promise.resolve({}) })) as ReactElement<Record<string, unknown>>;
    expect("captcha" in forgot.props).toBe(false);
  });

  test("the security headers, CSP included, are exactly as before", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { default: config } = await import("../next.config");
    expect(JSON.stringify(await config.headers!(), null, 2) + "\n").toBe(golden("headers.json"));
  });

  test("the captcha routes do not exist", async () => {
    for (const post of [signupPOST, resendPOST, recoverPOST]) {
      const response = await post(request({ email: "buyer@example.com", captchaToken: "good" }));
      expect(response.status).toBe(404);
    }
    expect(Object.values(mocks.auth).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });
});

describe("flag on: forms", () => {
  test("sign-up and forgot-password render one Turnstile slot inside the form; sign-in does not", () => {
    const rendered = renderAuthForms(SITE_KEY);
    for (const name of ["signup", "forgot-password"]) {
      const html = rendered[name];
      expect(html.match(/data-captcha="turnstile"/g)?.length, name).toBe(1);
      expect(html).toMatch(/<form class="auth-form">(?:(?!<\/form>)[\s\S])*data-captcha="turnstile"/);
      // Only the slot was added.
      expect(html.replace('<div class="auth-captcha" data-captcha="turnstile"></div>', "") + "\n").toBe(golden(`${name}.html`));
    }
    expect(rendered.signin + "\n").toBe(golden("signin.html"));
    expect(rendered["update-password"] + "\n").toBe(golden("update-password.html"));
  });

  test("pages hand the site key to the sign-up and reset forms", async () => {
    flagOn();
    const home = (await HomePage({ searchParams: Promise.resolve({}) })) as ReactElement<Record<string, unknown>>;
    expect(home.props.captcha).toEqual({ siteKey: SITE_KEY });
    const forgot = (await ForgotPasswordPage({ searchParams: Promise.resolve({}) })) as ReactElement<Record<string, unknown>>;
    expect(forgot.props.captcha).toEqual({ siteKey: SITE_KEY });
    // Flag on without a site key: the forms still use the routes (which refuse tokenless requests).
    vi.stubEnv("TURNSTILE_SITE_KEY", " ");
    const keyless = (await HomePage({ searchParams: Promise.resolve({}) })) as ReactElement<Record<string, unknown>>;
    expect(keyless.props.captcha).toEqual({ siteKey: null });
    expect(renderToStaticMarkup(keyless)).not.toContain("data-captcha");
  });

  test("the CSP lets the Turnstile script, iframe and calls through", async () => {
    flagOn();
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { default: config } = await import("../next.config");
    const rules = await config.headers!();
    const csp = rules[0].headers.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com;");
    expect(csp).toContain("connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com;");
    expect(csp).toContain("frame-src https://challenges.cloudflare.com;");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  test("every captcha branch in the forms sends a fresh token", () => {
    const portal = readFileSync(new URL("../components/auth-portal.tsx", import.meta.url), "utf8");
    const reset = readFileSync(new URL("../components/preview-form.tsx", import.meta.url), "utf8");
    for (const [source, routes] of [[portal, ["/api/auth/signup", "/api/auth/resend"]], [reset, ["/api/auth/recover"]]] as const) {
      for (const route of routes) {
        expect(source).toMatch(new RegExp(`postAuthRoute(<[^>]+>)?\\("${route}", \\{[^}]*captchaToken: await turnstile\\.getToken\\(\\)`, "s"));
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------

let verifyCalls: URLSearchParams[] = [];

function stubCloudflare() {
  verifyCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe(SITEVERIFY);
    const form = new URLSearchParams(String(init?.body));
    verifyCalls.push(form);
    if (form.get("response") === "down") return new Response("oops", { status: 500 });
    return Response.json({ success: form.get("response") === "good" });
  }));
}

function request(body: unknown, opts: { ip?: string; origin?: string | null; path?: string } = {}): Request {
  const headers = new Headers({ "content-type": "application/json", "x-vercel-forwarded-for": opts.ip ?? "203.0.113.7" });
  if (opts.origin !== null) headers.set("origin", opts.origin ?? "https://my.roboticscenter.ai");
  return new Request(`https://my.roboticscenter.ai${opts.path ?? "/api/auth/signup"}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const signupBody = { email: " buyer@example.com ", password: "Str0ng!Passw0rd ", firstName: "Ada", lastName: "Lovelace" };

describe("flag on: server routes", () => {
  beforeEach(() => {
    flagOn();
    stubCloudflare();
  });

  test("sign-up: verified token, then the same signUp the browser made, on the portal's own callback", async () => {
    mocks.auth.signUp.mockResolvedValue({ data: { session: null, user: {} }, error: null });
    const response = await signupPOST(request({ ...signupBody, captchaToken: "good" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, session: false });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-supabase-cache")).toBe("set-by-client");
    expect(verifyCalls).toHaveLength(1);
    expect(verifyCalls[0].get("response")).toBe("good");
    expect(verifyCalls[0].get("remoteip")).toBe("203.0.113.7");
    expect(verifyCalls[0].get("secret")).toBe("test-secret");
    expect(mocks.auth.signUp).toHaveBeenCalledWith({
      email: "buyer@example.com",
      password: "Str0ng!Passw0rd ",
      options: {
        emailRedirectTo: "https://my.roboticscenter.ai/auth/callback",
        data: { first_name: "Ada", last_name: "Lovelace", full_name: "Ada Lovelace" },
      },
    });
  });

  test("no token, a failed token, a cross-site POST: refused before Supabase is called", async () => {
    for (const body of [signupBody, { ...signupBody, captchaToken: "" }, { ...signupBody, captchaToken: "bad" }]) {
      const response = await signupPOST(request(body, { ip: "198.51.100.1" }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, error: { status: 400, code: "captcha_failed" } });
    }
    expect((await signupPOST(request({ ...signupBody, captchaToken: "good" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await signupPOST(request({ ...signupBody, captchaToken: "good" }, { origin: null }))).status).toBe(403);
    expect(mocks.auth.signUp).not.toHaveBeenCalled();
  });

  test("no secret, or Cloudflare down: 503, fail closed", async () => {
    flagOn(null);
    expect((await signupPOST(request({ ...signupBody, captchaToken: "good" }))).status).toBe(503);
    flagOn();
    expect((await signupPOST(request({ ...signupBody, captchaToken: "down" }, { ip: "198.51.100.2" }))).status).toBe(503);
    expect(mocks.auth.signUp).not.toHaveBeenCalled();
  });

  test("a Supabase error keeps its status and code, so the form's messages still apply", async () => {
    mocks.auth.signUp.mockResolvedValue({
      data: { session: null, user: null },
      error: new AuthApiError("Email rate limit exceeded", 429, "over_email_send_rate_limit"),
    });
    const response = await signupPOST(request({ ...signupBody, captchaToken: "good" }));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ ok: false, error: { status: 429, code: "over_email_send_rate_limit" } });
  });

  test(`per IP: request ${AUTH_ROUTE_LIMITS.signup + 1} is a 429 with Retry-After, before Cloudflare or Supabase`, async () => {
    mocks.auth.signUp.mockResolvedValue({ data: { session: null, user: {} }, error: null });
    for (let i = 0; i < AUTH_ROUTE_LIMITS.signup; i++) {
      // Failed captchas count too: the limit is on requests.
      const token = i % 2 ? "good" : "bad";
      await signupPOST(request({ ...signupBody, captchaToken: token }, { ip: "192.0.2.10" }));
    }
    const calls = verifyCalls.length;
    const limited = await signupPOST(request({ ...signupBody, captchaToken: "good" }, { ip: "192.0.2.10" }));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toEqual({ ok: false, error: { status: 429, code: "over_request_rate_limit" } });
    expect(verifyCalls.length).toBe(calls);
    // Another IP, and another route for the same IP, are separate buckets.
    expect((await signupPOST(request({ ...signupBody, captchaToken: "good" }, { ip: "192.0.2.11" }))).status).toBe(200);
    mocks.auth.resend.mockResolvedValue({ data: {}, error: null });
    expect((await resendPOST(request({ email: "a@example.com", captchaToken: "good" }, { ip: "192.0.2.10", path: "/api/auth/resend" }))).status).toBe(200);
  });

  test("resend: verified token, then the signup-confirmation resend to the portal callback", async () => {
    mocks.auth.resend.mockResolvedValue({ data: {}, error: null });
    const response = await resendPOST(request({ email: "buyer@example.com", captchaToken: "good" }, { path: "/api/auth/resend" }));
    expect(response.status).toBe(200);
    expect(mocks.auth.resend).toHaveBeenCalledWith({
      type: "signup",
      email: "buyer@example.com",
      options: { emailRedirectTo: "https://my.roboticscenter.ai/auth/callback" },
    });
    expect((await resendPOST(request({ email: "buyer@example.com" }, { path: "/api/auth/resend", ip: "198.51.100.9" }))).status).toBe(400);
  });

  test("recover: verified token, then the reset email to the portal callback", async () => {
    mocks.auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    const response = await recoverPOST(request({ email: "buyer@example.com", captchaToken: "good" }, { path: "/api/auth/recover" }));
    expect(response.status).toBe(200);
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith("buyer@example.com", {
      redirectTo: "https://my.roboticscenter.ai/auth/callback",
    });
    expect((await recoverPOST(request({ email: "buyer@example.com", captchaToken: "bad" }, { path: "/api/auth/recover", ip: "198.51.100.9" }))).status).toBe(400);
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });
});

describe("client helper", () => {
  test("a refused route becomes the AuthApiError Supabase would have thrown", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, error: { status: 429, code: "over_request_rate_limit" } }, { status: 429 })));
    const error = await postAuthRoute("/api/auth/signup", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthApiError);
    expect((error as AuthApiError).status).toBe(429);
    expect((error as AuthApiError).code).toBe("over_request_rate_limit");

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, session: true })));
    await expect(postAuthRoute("/api/auth/signup", {})).resolves.toEqual({ ok: true, session: true });
  });
});
