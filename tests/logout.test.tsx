import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerSupabaseClient: vi.fn(),
  referer: null as string | null,
  cookies: [] as { name: string; value: string }[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => mocks.cookies }),
  headers: async () =>
    new Headers(mocks.referer === null ? {} : { referer: mocks.referer }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mocks.createServerSupabaseClient,
}));

import * as logoutRoute from "@/app/api/logout/route";
import LogoutPage from "@/app/logout/page";

function postRequest(options?: { origin?: string; returnTo?: string }) {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
  });
  if (options?.origin !== undefined) {
    headers.set("origin", options.origin);
  }
  const body = new URLSearchParams();
  if (options?.returnTo) body.set("return_to", options.returnTo);
  return new Request("https://login-preview.example/api/logout", {
    method: "POST",
    headers,
    body,
  });
}

function findElement(node: ReactNode, type: string): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const props = node.props as { children?: ReactNode };
  for (const child of Children.toArray(props.children)) {
    const match = findElement(child, type);
    if (match) return match;
  }
  return null;
}

beforeEach(() => {
  mocks.referer = null;
  mocks.cookies = [];
  mocks.createServerSupabaseClient.mockReset();
  vi.stubEnv(
    "AUTH_ALLOWED_RETURN_ORIGINS",
    "https://website-preview.example",
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("logout", () => {
  test("GET /logout renders confirmation and cannot revoke a session", async () => {
    const page = await LogoutPage({
      searchParams: Promise.resolve({
        return_to: "https://website-preview.example/account",
      }),
    });
    const form = findElement(page, "form");
    expect(form?.props).toMatchObject({
      action: "/api/logout",
      method: "post",
    });
    expect(mocks.createServerSupabaseClient).not.toHaveBeenCalled();
    expect(logoutRoute).not.toHaveProperty("GET");
  });

  test.each([undefined, "https://evil.example"])(
    "POST rejects missing or cross-origin Origin %s before Supabase",
    async (origin) => {
      const response = await logoutRoute.POST(postRequest({ origin }));
      expect(response.status).toBe(403);
      expect(mocks.createServerSupabaseClient).not.toHaveBeenCalled();
    },
  );

  test("POST globally revokes and redirects to an allowed destination", async () => {
    const signOut = vi.fn().mockResolvedValue({ error: null });
    mocks.createServerSupabaseClient.mockImplementation(
      async (responseHeaders: Headers) => {
        responseHeaders.set("Cache-Control", "private, no-store");
        return { auth: { signOut } };
      },
    );

    const response = await logoutRoute.POST(
      postRequest({
        origin: "https://login-preview.example",
        returnTo: "https://website-preview.example/account?signed_out=1",
      }),
    );

    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://website-preview.example/account?signed_out=1",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  test.each([
    "https://evil.example/steal",
    "blob:https://website-preview.example/attacker-value",
  ])("POST rejects unsafe return destination %s", async (returnTo) => {
    mocks.createServerSupabaseClient.mockResolvedValue({
      auth: { signOut: vi.fn().mockResolvedValue({ error: null }) },
    });
    const response = await logoutRoute.POST(
      postRequest({
        origin: "https://login-preview.example",
        returnTo,
      }),
    );
    expect(response.headers.get("location")).toBe(
      "https://login-preview.example/",
    );
  });

  test.each([
    ["returns an error", vi.fn().mockResolvedValue({ error: new Error("down") })],
    ["throws", vi.fn().mockRejectedValue(new Error("down"))],
  ])("does not claim success if global revocation %s", async (_, signOut) => {
    mocks.createServerSupabaseClient.mockResolvedValue({ auth: { signOut } });
    const response = await logoutRoute.POST(
      postRequest({
        origin: "https://login-preview.example",
        returnTo: "https://website-preview.example/",
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://login-preview.example/logout?error=failed&return_to=https%3A%2F%2Fwebsite-preview.example%2F",
    );
  });

  test.each([
    { name: "AuthSessionMissingError" },
    { code: "refresh_token_not_found" },
    { code: "session_expired" },
    { code: "session_not_found" },
  ])("an ended session counts as signed out: %o", async (error) => {
    mocks.createServerSupabaseClient.mockResolvedValue({
      auth: { signOut: vi.fn().mockResolvedValue({ error }) },
    });
    const response = await logoutRoute.POST(
      postRequest({
        origin: "https://login-preview.example",
        returnTo: "https://website-preview.example/",
      }),
    );
    expect(response.headers.get("location")).toBe(
      "https://website-preview.example/",
    );
  });

  const render = async (params: { error?: string } = {}) =>
    renderToStaticMarkup(
      await LogoutPage({ searchParams: Promise.resolve(params) }),
    );

  test.each([
    "https://www.roboticscenter.ai/",
    "https://roboticscenter.ai/",
    "https://website-preview.example/account",
  ])("sends the form by itself for our own site %s", async (referer) => {
    mocks.referer = referer;
    expect(await render()).toContain("<script>");
  });

  test.each([
    null,
    "null",
    "",
    "https://evil.example/",
    "https://www.roboticscenter.ai.evil.example/",
    "http://www.roboticscenter.ai/",
    "https://login-preview.example/launcher",
  ])("asks first for referer %s", async (referer) => {
    mocks.referer = referer;
    const html = await render();
    expect(html).not.toContain("<script>");
    expect(html).toContain("Sign out everywhere?");
  });

  test("shows a failure with a retry and never resends by itself", async () => {
    mocks.referer = "https://www.roboticscenter.ai/";
    mocks.cookies = [{ name: "sb-test-auth-token.0", value: "x" }];
    const html = await render({ error: "failed" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Sign out did not finish");
    expect(html).toContain("Try again");
    expect(html).not.toContain("<script>");
  });

  test("asks to sign in again when no session is left to end", async () => {
    const html = await render({ error: "failed" });
    expect(html).toContain("Sign in again");
    expect(html).not.toContain("<form");
  });
});
