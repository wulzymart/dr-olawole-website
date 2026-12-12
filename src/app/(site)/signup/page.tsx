import type { Metadata } from "next";
import Link from "next/link";
import { SignupForm } from "./signup-form";
import { safeNextPath } from "@/lib/patient-auth";

export const metadata: Metadata = {
  title: "Patient sign in",
  description: "Create a patient account or sign in to manage your appointments.",
  robots: { index: false, follow: false },
};

const NOTICES: Record<string, string> = {
  expired: "Your session expired. Please sign in again.",
  invalid_token: "That confirmation link is not valid any more. Sign in below and we will send a new one.",
  token_expired: "That confirmation link has expired. Sign in below and we will send a new one.",
  email_already_verified: "Your email is already confirmed. Sign in below.",
};

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; error?: string; verified?: string }> }) {
  const { next, error, verified } = await searchParams;
  const notice =
    (error ? NOTICES[error] : undefined) ??
    (verified !== undefined ? "Your email is confirmed. Sign in below." : undefined);
  const safeNext = safeNextPath(next, "/account");

  return (
    <div className="mx-auto max-w-xl px-5 py-14 sm:px-8 lg:py-20">
      <Link href="/" className="text-sm text-muted-foreground underline underline-offset-4">
        ← Back to the website
      </Link>
      <h1 className="display-2 mt-6">Your appointments, in one place</h1>
      <p className="lede mt-3 measure">
        Create an account with your email to manage your bookings. Already booked as a guest? Use the same email —
        your appointments appear here once you confirm it.
      </p>
      {notice && (
        <p role="alert" className="mt-6 rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
          {notice}
        </p>
      )}
      <div className="mt-10">
        <SignupForm next={safeNext} />
      </div>
    </div>
  );
}
