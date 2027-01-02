import { NextResponse } from "next/server";
import { safeExternalReturnUrl } from "@/lib/auth/redirects";
import { hasSameOrigin } from "@/lib/auth/request";
import { createServerSupabaseClient } from "@/lib/supabase/server";

/** An expired or already ended session has nothing left to revoke. */
function isAlreadySignedOut(error: { name?: string; code?: string } | null): boolean {
  return (
    error?.name === "AuthSessionMissingError" ||
    ["refresh_token_not_found", "session_not_found", "session_expired"].includes(
      error?.code ?? "",
    )
  );
}

export async function POST(request: Request) {
  const requestUrl = new URL(request.url);
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ error: "Invalid request origin" }, { status: 403 });
  }

  const formData = await request.formData();
  const target = safeExternalReturnUrl(
    String(formData.get("return_to") ?? ""),
    `${requestUrl.origin}/`,
  );
  const responseHeaders = new Headers();
  let failed: boolean;
  try {
    const supabase = await createServerSupabaseClient(responseHeaders);
    const { error } = await supabase.auth.signOut({ scope: "global" });
    failed = Boolean(error) && !isAlreadySignedOut(error);
  } catch {
    failed = true;
  }

  // A page with a retry, never raw JSON: the visitor came here by a form.
  let destination = target;
  if (failed) {
    destination = new URL("/logout", requestUrl.origin);
    destination.searchParams.set("error", "failed");
    destination.searchParams.set("return_to", target.href);
  }

  return NextResponse.redirect(destination, {
    status: 303,
    headers: responseHeaders,
  });
}
