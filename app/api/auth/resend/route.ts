import { guardAuthRoute, stringField } from "@/lib/auth/captcha-server";
import { okResponse, supabaseErrorResponse } from "@/lib/auth/auth-route-supabase";
import { signupConfirmationResendParams } from "@/lib/auth/resend-confirmation";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** Resend the sign-up confirmation behind the human check (CAPTCHA_AUTH_ENABLED; 404 when off). */
export async function POST(request: Request) {
  const guarded = await guardAuthRoute(request, "resend");
  if (guarded instanceof Response) return guarded;
  const { body, origin } = guarded;

  const responseHeaders = new Headers();
  try {
    const supabase = await createServerSupabaseClient(responseHeaders);
    const { error } = await supabase.auth.resend(
      signupConfirmationResendParams(stringField(body, "email"), origin),
    );
    if (error) return supabaseErrorResponse(error, responseHeaders);
    return okResponse({}, responseHeaders);
  } catch (caught) {
    return supabaseErrorResponse(caught, responseHeaders);
  }
}
