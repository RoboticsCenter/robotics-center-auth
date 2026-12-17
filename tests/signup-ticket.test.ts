import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ signUp: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ auth: { signUp: mocks.signUp } })),
}));

import {
  SIGNUP_TICKET_TTL_SECONDS,
  issueSignupTicket,
  verifySignupTicket,
} from "@/lib/auth/signup-ticket";
import { POST as signupPOST } from "@/app/api/auth/signup/route";
import { resetAuthRouteSlots } from "@/lib/auth/captcha-server";

const SECRET = "test-secret";
const IAT = 1797465600; // 2026-12-17T00:00:00Z
const AT = (seconds: number) => (IAT + seconds) * 1000;

/**
 * Computed outside Node (Python hmac, and `openssl dgst -sha256 -hmac test-secret` over
 * "v1|buyer@example.com|1797465600"). The hook's SQL must produce the same hex for the same inputs.
 */
const VECTOR = "v1.1797465600.7fabc6e298041cf78ef74b11bbd0dbd81864cfe54a8db19e1bc8a8766c91348f";

describe("signup ticket format", () => {
  test("matches the cross-checked vector; the email is trimmed and lowercased", () => {
    expect(issueSignupTicket(" Buyer@Example.com ", SECRET, AT(0))).toBe(VECTOR);
    expect(issueSignupTicket("buyer@example.com", SECRET, AT(0) + 999)).toBe(VECTOR);
  });

  test("valid for 30 minutes from issue, 60 s of clock skew the other way, and nothing else", () => {
    expect(verifySignupTicket(VECTOR, "BUYER@example.com", SECRET, AT(0))).toBe(true);
    expect(verifySignupTicket(VECTOR, "buyer@example.com", SECRET, AT(SIGNUP_TICKET_TTL_SECONDS))).toBe(true);
    expect(verifySignupTicket(VECTOR, "buyer@example.com", SECRET, AT(SIGNUP_TICKET_TTL_SECONDS + 1))).toBe(false);
    expect(verifySignupTicket(VECTOR, "buyer@example.com", SECRET, AT(-60))).toBe(true);
    expect(verifySignupTicket(VECTOR, "buyer@example.com", SECRET, AT(-61))).toBe(false);
  });

  test("bound to the address and the key; tampering or a malformed value fails", () => {
    expect(verifySignupTicket(VECTOR, "other@example.com", SECRET, AT(0))).toBe(false);
    expect(verifySignupTicket(VECTOR, "buyer@example.com", "another-secret", AT(0))).toBe(false);
    const bumped = VECTOR.replace("1797465600", "1797465601");
    expect(verifySignupTicket(bumped, "buyer@example.com", SECRET, AT(0))).toBe(false);
    for (const bad of [undefined, null, 42, "", "v2.1797465600.00", VECTOR.toUpperCase(), `${VECTOR}0`]) {
      expect(verifySignupTicket(bad, "buyer@example.com", SECRET, AT(0))).toBe(false);
    }
  });
});

describe("the signup route issues it, after the captcha", () => {
  beforeEach(() => {
    vi.stubEnv("CAPTCHA_AUTH_ENABLED", "true");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "turnstile-secret");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      Response.json({ success: new URLSearchParams(String(init?.body)).get("response") === "good" })));
    resetAuthRouteSlots();
    mocks.signUp.mockReset();
    mocks.signUp.mockResolvedValue({ data: { session: null, user: {} }, error: null });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function post(captchaToken: string, ip = "203.0.113.20") {
    return signupPOST(new Request("https://my.roboticscenter.ai/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://my.roboticscenter.ai", "x-vercel-forwarded-for": ip },
      body: JSON.stringify({ email: "Buyer@Example.com", password: "Str0ng!Passw0rd", firstName: "Ada", lastName: "L", captchaToken }),
    }));
  }

  test("with the key set: a valid ticket for this address in user_metadata, next to the name fields", async () => {
    vi.stubEnv("SIGNUP_TICKET_SECRET", SECRET);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AT(0));
    expect((await post("good")).status).toBe(200);
    const data = mocks.signUp.mock.calls[0][0].options.data;
    expect(data).toEqual({ first_name: "Ada", last_name: "L", full_name: "Ada L", signup_ticket: VECTOR });
    expect(verifySignupTicket(data.signup_ticket, "buyer@example.com", SECRET, AT(0))).toBe(true);
  });

  test("a failed captcha gets no ticket because Supabase is never called", async () => {
    vi.stubEnv("SIGNUP_TICKET_SECRET", SECRET);
    expect((await post("bad")).status).toBe(400);
    expect(mocks.signUp).not.toHaveBeenCalled();
  });

  test("no key: sign-up goes on without a ticket (the hook decides), and says so in the log", async () => {
    vi.stubEnv("SIGNUP_TICKET_SECRET", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await post("good")).status).toBe(200);
    expect("signup_ticket" in mocks.signUp.mock.calls[0][0].options.data).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("SIGNUP_TICKET_SECRET"));
  });
});
