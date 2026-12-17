/**
 * App-level human check (Cloudflare Turnstile) on the portal's abusable, email-sending entry points:
 * sign-up, resend-confirmation and password reset. Behind CAPTCHA_AUTH_ENABLED (default off).
 *
 * Why app-level and not Supabase's own captcha: that switch covers the whole hynhx project, and the ERP
 * (staff OTP login, customer-portal OTP, server-side OTP, prod-monitor) calls the same endpoints without a
 * token. So the portal checks the token itself, on its own server routes (app/api/auth/*), and only then
 * calls Supabase. Password sign-in stays in the browser without a captcha; its per-IP limit is
 * Supabase's (Authentication -> Rate Limits), which sees the visitor's real IP only from the browser.
 *
 * Flag off: the forms render and call Supabase exactly as before, the CSP is unchanged, and the server
 * routes answer 404 (tests/captcha-auth.test.tsx).
 *
 * Both values are read on the server only: pages pass the site key down as a prop, so the flag can be
 * flipped with an env change and a redeploy, without a NEXT_PUBLIC_ build-time variable.
 */

/** Where the Turnstile script and challenge iframe come from (also allowed by the CSP when on). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export function isCaptchaAuthEnabled(): boolean {
  return process.env.CAPTCHA_AUTH_ENABLED === "true";
}

/**
 * The site key a page passes to its form, or null when the widget must not render. Flag on without a
 * site key also gives null: the form then uses the server route without a token and is refused there,
 * so a misconfiguration fails closed instead of quietly skipping the check.
 */
export function captchaSiteKey(): string | null {
  if (!isCaptchaAuthEnabled()) return null;
  const key = process.env.TURNSTILE_SITE_KEY?.trim();
  return key ? key : null;
}

/**
 * Props a page spreads onto its form: none at all when the flag is off, so the element (and its
 * rendered HTML) is exactly what it was before this flag existed.
 */
export function captchaFormProps(): { captcha?: { siteKey: string | null } } {
  return isCaptchaAuthEnabled() ? { captcha: { siteKey: captchaSiteKey() } } : {};
}
