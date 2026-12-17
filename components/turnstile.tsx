"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { TURNSTILE_ORIGIN } from "@/lib/auth/captcha";

/**
 * Cloudflare Turnstile for the portal's sign-up, resend and reset forms (lib/auth/captcha.ts has the why).
 *
 * `slot` goes inside the form; `getToken()` is awaited right before each POST to app/api/auth/* and
 * returns a FRESH token every time (tokens are single-use: sign-up then resend needs two).
 *
 * "execute" mode with "interaction-only" appearance: nothing runs until submit, and most visitors never see
 * a challenge. The script loads only when a site key is passed, i.e. only with the flag on.
 *
 * No site key: `slot` is null, no script, and `getToken()` resolves to undefined.
 */

const SCRIPT_SRC = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
/** Long enough for a person to solve an interactive challenge. */
const TOKEN_TIMEOUT_MS = 120_000;

type TurnstileApi = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  execute(widgetId: string): void;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("captcha_unavailable"));
    script.onerror = () => {
      scriptPromise = null;
      script.remove();
      reject(new Error("captcha_unavailable"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

type Pending = { resolve: (token: string) => void; reject: (error: Error) => void };
type Widget = { api: TurnstileApi; id: string };

export function useTurnstile(siteKey: string | null | undefined): {
  slot: ReactNode;
  getToken: () => Promise<string | undefined>;
} {
  const enabled = Boolean(siteKey);
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<Promise<Widget> | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const usedRef = useRef(false);

  const ensureWidget = useCallback((): Promise<Widget> => {
    if (widgetRef.current) return widgetRef.current;
    const created = loadTurnstile().then((api) => {
      const container = containerRef.current;
      if (!container) throw new Error("captcha_unmounted");
      const settle = (outcome: { token: string } | { error: string }) => {
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (!pending) return;
        if ("token" in outcome) pending.resolve(outcome.token);
        else pending.reject(new Error(outcome.error));
      };
      const id = api.render(container, {
        sitekey: siteKey,
        execution: "execute",
        appearance: "interaction-only",
        size: "flexible",
        callback: (token: string) => settle({ token }),
        "error-callback": () => settle({ error: "captcha_failed" }),
        "expired-callback": () => settle({ error: "captcha_expired" }),
        "timeout-callback": () => settle({ error: "captcha_timeout" }),
      });
      return { api, id };
    });
    widgetRef.current = created;
    // A failed load (blocked script, flaky network) may succeed on the next submit.
    created.catch(() => {
      if (widgetRef.current === created) widgetRef.current = null;
    });
    return created;
  }, [siteKey]);

  useEffect(() => {
    if (!enabled) return;
    // Load and render ahead of the first submit so it does not wait on the script.
    ensureWidget().catch(() => {});
    return () => {
      const widget = widgetRef.current;
      widgetRef.current = null;
      usedRef.current = false;
      pendingRef.current?.reject(new Error("captcha_unmounted"));
      pendingRef.current = null;
      widget?.then((w) => w.api.remove(w.id)).catch(() => {});
    };
  }, [enabled, ensureWidget]);

  const getToken = useCallback(async (): Promise<string | undefined> => {
    if (!enabled) return undefined;
    const widget = await ensureWidget();
    return new Promise<string>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingRef.current = null;
        reject(new Error("captcha_timeout"));
      }, TOKEN_TIMEOUT_MS);
      pendingRef.current = {
        resolve: (token) => {
          window.clearTimeout(timer);
          resolve(token);
        },
        reject: (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      };
      // A used (or failed) widget must be reset before it can produce another token.
      if (usedRef.current) widget.api.reset(widget.id);
      usedRef.current = true;
      widget.api.execute(widget.id);
    });
  }, [enabled, ensureWidget]);

  const slot = enabled ? (
    <div ref={containerRef} className="auth-captcha" data-captcha="turnstile" />
  ) : null;

  return { slot, getToken };
}
