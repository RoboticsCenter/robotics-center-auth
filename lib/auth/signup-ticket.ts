import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The signup ticket: proof that a sign-up came through the portal's /api/auth/signup AFTER the Turnstile
 * check, for the before-user-created hook on hynhx to require.
 *
 * Why: the publishable key is public, so a script can POST hynhx /auth/v1/signup directly and never meet
 * the portal's captcha or rate limit. The hook refuses an email sign-up whose user_metadata.signup_ticket
 * is missing, forged, for another address, or older than 30 minutes. (The hook side, and what it lets
 * through without a ticket — OAuth, ERP OTP, admin-created users — live with the hook, not here.)
 *
 * Format (the hook re-derives it; do not change one side without the other):
 *
 *   signup_ticket = "v1." + iat + "." + hex(HMAC-SHA256(SIGNUP_TICKET_SECRET, "v1|" + lower(trim(email)) + "|" + iat))
 *
 * iat is whole Unix seconds; hex is lowercase. Valid while 0 <= now - iat <= 1800 (60 s of clock skew
 * is tolerated the other way). The key is SIGNUP_TICKET_SECRET (server env only; the hook holds the same
 * value in Vault).
 *
 * Postgres equivalent for the hook (pgcrypto):
 *   encode(extensions.hmac('v1|' || lower(trim(email)) || '|' || iat, secret, 'sha256'), 'hex')
 */

export const SIGNUP_TICKET_VERSION = "v1";
export const SIGNUP_TICKET_TTL_SECONDS = 30 * 60;
const CLOCK_SKEW_SECONDS = 60;

function mac(secret: string, email: string, iat: number): string {
  return createHmac("sha256", secret)
    .update(`${SIGNUP_TICKET_VERSION}|${email.trim().toLowerCase()}|${iat}`)
    .digest("hex");
}

/** The secret, or null when unset (then no ticket is issued; see the signup route). */
export function signupTicketSecret(): string | null {
  const secret = process.env.SIGNUP_TICKET_SECRET?.trim();
  return secret ? secret : null;
}

export function issueSignupTicket(email: string, secret: string, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  return `${SIGNUP_TICKET_VERSION}.${iat}.${mac(secret, email, iat)}`;
}

/** The hook's check, in TypeScript: the reference the SQL must agree with (tests/signup-ticket.test.ts). */
export function verifySignupTicket(ticket: unknown, email: string, secret: string, nowMs = Date.now()): boolean {
  if (typeof ticket !== "string") return false;
  const match = /^v1\.(\d{1,12})\.([0-9a-f]{64})$/.exec(ticket);
  if (!match) return false;
  const iat = Number(match[1]);
  const age = Math.floor(nowMs / 1000) - iat;
  if (age > SIGNUP_TICKET_TTL_SECONDS || age < -CLOCK_SKEW_SECONDS) return false;
  const expected = Buffer.from(mac(secret, email, iat), "hex");
  return timingSafeEqual(expected, Buffer.from(match[2], "hex"));
}
