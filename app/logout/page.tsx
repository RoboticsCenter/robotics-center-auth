import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { isOwnSiteReferrer, safeExternalReturnUrl } from "@/lib/auth/redirects";

export const metadata: Metadata = {
  title: "Sign out",
};

type Props = {
  searchParams: Promise<{ return_to?: string; error?: string }>;
};

// Runs while the page is still loading, so the browser replaces this history
// entry and Back does not land on it again.
const AUTO_SUBMIT = 'document.getElementById("logout-form").submit()';

export default async function LogoutPage({ searchParams }: Props) {
  const { return_to: returnTo, error } = await searchParams;
  const failed = Boolean(error);
  // One click: the visitor already pressed "Sign out" on one of our own
  // websites. Anybody else gets the question, so that a foreign page cannot
  // sign people out. After a failure nothing is sent by itself.
  const auto = !failed && isOwnSiteReferrer((await headers()).get("referer"));
  // A failed call usually drops this browser's session as well. Sending the form
  // again would then end nothing and still look like success.
  const canRetry =
    !failed ||
    (await cookies())
      .getAll()
      .some((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name) && c.value);

  return (
    <AuthShell>
      <section className="auth-card auth-card-secondary">
        <div className="secondary-heading" role={failed ? "alert" : undefined}>
          <p className="eyebrow">Secure sign out</p>
          <h1>
            {failed
              ? "Sign out did not finish"
              : auto
                ? "Signing you out"
                : "Sign out everywhere?"}
          </h1>
          <p>
            {failed
              ? canRetry
                ? "You may still be signed in. Try again."
                : "We could not confirm that your other sessions ended. Sign in again, then sign out once more."
              : auto
                ? "If nothing happens, press Sign out."
                : "This ends your Robotics Center session in this browser and revokes the shared session used by connected applications."}
          </p>
        </div>
        {canRetry ? (
          <form
            className="auth-form"
            id="logout-form"
            action="/api/logout"
            method="post"
          >
            {returnTo ? (
              <input type="hidden" name="return_to" value={returnTo} />
            ) : null}
            <button className="primary-button" type="submit">
              {failed ? "Try again" : "Sign out"}
            </button>
          </form>
        ) : (
          <Link className="primary-button button-link" href="/">
            Sign in again
          </Link>
        )}
        {failed ? (
          <a
            className="back-link"
            href={safeExternalReturnUrl(returnTo, "https://www.roboticscenter.ai/").href}
          >
            Back to website
          </a>
        ) : auto ? null : (
          <Link className="back-link" href="/launcher">
            Keep me signed in
          </Link>
        )}
        {auto ? <script dangerouslySetInnerHTML={{ __html: AUTO_SUBMIT }} /> : null}
      </section>
    </AuthShell>
  );
}
