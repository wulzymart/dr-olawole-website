import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getRecoveryAccess } from "./access";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
};

export default async function ResetPasswordPage() {
  const access = await getRecoveryAccess();
  if (!access) redirect("/forgot-password?error=recovery-required");

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden bg-pine-900 p-14 text-cream lg:flex lg:flex-col lg:justify-between">
        <Link href="/" className="font-display text-2xl font-semibold">← Back to the website</Link>
        <p className="display-2 max-w-md">Care for patients. Write for everyone.</p>
      </div>
      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-sm">
          <h1 className="display-3">Choose a new password</h1>
          <p className="mt-3 text-muted-foreground">
            Use at least 12 characters. You will be signed out everywhere after saving.
          </p>
          <div className="mt-8">
            <ResetPasswordForm />
          </div>
          <Link href="/" className="mt-10 inline-block text-sm text-muted-foreground underline lg:hidden">
            Back to the website
          </Link>
        </div>
      </div>
    </div>
  );
}
