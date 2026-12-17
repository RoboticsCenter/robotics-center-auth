import { renderToStaticMarkup } from "react-dom/server";
import { AuthPortal } from "@/components/auth-portal";
import { PreviewForm } from "@/components/preview-form";

/** Every portal form that sends email or creates an account, by golden-file name. */
/** `captchaSiteKey` undefined: the flag-off props (none). A string: the flag-on props. */
export function renderAuthForms(captchaSiteKey?: string): Record<string, string> {
  const captcha = captchaSiteKey !== undefined ? { captcha: { siteKey: captchaSiteKey } } : {};
  return {
    "signin": renderToStaticMarkup(<AuthPortal {...captcha} />),
    "signup": renderToStaticMarkup(<AuthPortal initialMode="signup" returnTo="/oauth/client-start?intent=signup" {...captcha} />),
    "forgot-password": renderToStaticMarkup(<PreviewForm mode="forgot" returnTo="/launcher" {...captcha} />),
    "update-password": renderToStaticMarkup(<PreviewForm mode="update" returnTo="/launcher" />),
  };
}
