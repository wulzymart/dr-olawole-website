import type { Metadata } from "next";
import Link from "next/link";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = {
  title: "Forgot password",
  robots: { index: false, follow: false },
};

const NOTICES: Record<string, string> = {
  expired: "That password-reset link has expired or was already used. Request a new one.",
  unavailable: "Password reset is temporarily unavailable. Please try again shortly.",
  "recovery-required": "Open the reset link from your email first, then choose a new password.",
  signout:
    "Your password was changed, but some sessions could not be signed out. Sign out of any other devices, then sign in again with your new password.",
};

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const notice = error ? NOTICES[error] : undefined;

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden bg-pine-900 p-14 text-cream lg:flex lg:flex-col lg:justify-between">
        <Link href="/" className="font-display text-2xl font-semibold">← Back to the website</Link>
        <p className="display-2 max-w-md">Care for patients. Write for everyone.</p>
      </div>
      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-sm">
          <h1 className="display-3">Forgot password</h1>
          <p className="mt-3 text-muted-foreground">
            Enter the email you use for your account and we will send a link to choose a new password.
          </p>
          {notice && (
            <p role="alert" className="mt-6 rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
              {notice}
            </p>
          )}
          <div className="mt-8">
            <ForgotPasswordForm />
          </div>
          <Link href="/" className="mt-10 inline-block text-sm text-muted-foreground underline lg:hidden">
            Back to the website
          </Link>
        </div>
      </div>
    </div>
  );
}
