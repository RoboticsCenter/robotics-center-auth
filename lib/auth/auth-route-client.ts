import { AuthApiError } from "@supabase/supabase-js";

/**
 * The browser half of app/api/auth/*: POST JSON, and on failure throw the same AuthApiError Supabase
 * would have thrown, so each form's existing error messages apply unchanged.
 */
export async function postAuthRoute<T extends Record<string, unknown>>(
  path: "/api/auth/signup" | "/api/auth/resend" | "/api/auth/recover",
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = (await response.json().catch(() => null)) as
    | ({ ok?: boolean; error?: { status?: number; code?: string } } & T)
    | null;
  if (response.ok && json?.ok) return json;
  const status = json?.error?.status ?? response.status;
  const code = json?.error?.code ?? "unexpected_failure";
  throw new AuthApiError(code, status, code);
}
