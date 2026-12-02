/**
 * Company mailboxes (roboticscenter.ai, deepawareai.com and their subdomains) never sign in here with a
 * password: only the email link / one-time code or Google, both of which prove the mailbox.
 *
 * Why: the auth project is shared with the ERP and the website, which admit staff by email. A password
 * session for a company address proves nothing about the mailbox (a password set on an account nobody
 * owned, a reused password), and the ERP accepts this portal's OAuth tokens for staff
 * (rc-erp STAFF_SESSION_METHODS: oauth_provider/authorization_code). Those tokens do not record how the
 * person signed in here, so this portal is where the method has to be checked.
 *
 * The server-side rule (`companySessionAllowed`) runs before any OAuth authorization is shown, approved or
 * auto-approved (app/oauth/consent/page.tsx, app/api/oauth/decision/route.ts). The form's checks in
 * components/auth-portal.tsx are only the friendly version of it.
 */

export const COMPANY_EMAIL_DOMAINS: readonly string[] = ["roboticscenter.ai", "deepawareai.com"];

/** `amr` methods that prove the mailbox: the email link / one-time code, and Google. */
export const COMPANY_SESSION_METHODS: readonly string[] = ["otp", "magiclink", "email", "oauth"];

export const COMPANY_PASSWORD_REFUSED =
  "Robotics Center addresses sign in with Google or an emailed sign-in link, not a password.";

export function isCompanyEmail(email: unknown): boolean {
  if (typeof email !== "string") return false;
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 1) return false;
  const domain = value.slice(at + 1).replace(/\.+$/u, "");
  if (domain.length === 0) return false;
  return COMPANY_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The token's `amr` methods; [] when absent or unreadable. */
export function amrMethods(claims: Record<string, unknown>): string[] {
  const amr = claims.amr;
  if (!Array.isArray(amr)) return [];
  return amr.map((entry: unknown) => {
    const method = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>).method : entry;
    return typeof method === "string" ? method : "";
  });
}

/**
 * May this session authorize an app? Any non-company address: yes (unchanged). A company address: only when
 * every `amr` method proves the mailbox, and there is at least one (fail closed).
 */
export function companySessionAllowed(claims: Record<string, unknown> | null | undefined): boolean {
  if (!claims) return false;
  if (!isCompanyEmail(claims.email)) return true;
  const methods = amrMethods(claims);
  return methods.length > 0 && methods.every((m) => COMPANY_SESSION_METHODS.includes(m));
}
