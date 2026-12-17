import { guardAuthRoute, stringField } from "@/lib/auth/captcha-server";
import { okResponse, supabaseErrorResponse } from "@/lib/auth/auth-route-supabase";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * Password-reset email behind the human check (CAPTCHA_AUTH_ENABLED; 404 when off). The form still sets
 * the return cookie itself before calling this; the reset link lands on /auth/callback as before.
 */
export async function POST(request: Request) {
  const guarded = await guardAuthRoute(request, "recover");
  if (guarded instanceof Response) return guarded;
  const { body, origin } = guarded;

  const responseHeaders = new Headers();
  try {
    const supabase = await createServerSupabaseClient(responseHeaders);
    const { error } = await supabase.auth.resetPasswordForEmail(stringField(body, "email"), {
      redirectTo: `${origin}/auth/callback`,
    });
    if (error) return supabaseErrorResponse(error, responseHeaders);
    return okResponse({}, responseHeaders);
  } catch (caught) {
    return supabaseErrorResponse(caught, responseHeaders);
  }
}
