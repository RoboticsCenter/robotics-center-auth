import { isAuthApiError } from "@supabase/supabase-js";
import { authRouteError } from "./captcha-server.ts";

/**
 * Supabase's answer, passed back in the shape the forms already understand: an auth API error keeps its
 * status and code (so "over_email_send_rate_limit", "weak_password" … read as before); anything else is
 * the sign-in service being unreachable.
 */
export function supabaseErrorResponse(error: unknown, headers: Headers): Response {
  if (isAuthApiError(error)) {
    const status = error.status >= 400 && error.status < 600 ? error.status : 400;
    return authRouteError(status, error.code ?? "unexpected_failure", headers);
  }
  return authRouteError(502, "request_timeout", headers);
}

export function okResponse(body: Record<string, unknown>, headers: Headers): Response {
  headers.set("Cache-Control", "private, no-store");
  return Response.json({ ok: true, ...body }, { headers });
}
