import { guardAuthRoute, stringField } from "@/lib/auth/captcha-server";
import { okResponse, supabaseErrorResponse } from "@/lib/auth/auth-route-supabase";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/**
 * Sign-up behind the human check (CAPTCHA_AUTH_ENABLED; 404 when off, and the form then calls Supabase
 * from the browser as before). Same call the browser made: the server client is PKCE too, and it writes
 * the code-verifier cookie onto this response, so the confirmation link still finishes in /auth/callback
 * in the same browser.
 */
export async function POST(request: Request) {
  const guarded = await guardAuthRoute(request, "signup");
  if (guarded instanceof Response) return guarded;
  const { body, origin } = guarded;

  const email = stringField(body, "email");
  const password = typeof body.password === "string" ? body.password.slice(0, 1024) : "";
  const firstName = stringField(body, "firstName", 100);
  const lastName = stringField(body, "lastName", 100);

  const responseHeaders = new Headers();
  try {
    const supabase = await createServerSupabaseClient(responseHeaders);
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: `${origin}/auth/callback`,
        data: {
          first_name: firstName,
          last_name: lastName,
          full_name: `${firstName} ${lastName}`.trim(),
        },
      },
    });
    if (error) return supabaseErrorResponse(error, responseHeaders);
    return okResponse({ session: Boolean(data.session) }, responseHeaders);
  } catch (caught) {
    return supabaseErrorResponse(caught, responseHeaders);
  }
}
