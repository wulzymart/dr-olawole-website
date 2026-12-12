import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser, isBootstrapAdmin } from "@/lib/auth";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

const NOTICES: Record<string, string> = {
  "not-admin": "That account does not have dashboard access.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; reset?: string; next?: string | string[] }>;
}) {
  const { error, reset, next } = await searchParams;
  // The proxy appends ?next=<dashboard path>; only ever follow a local dashboard path.
  const target = typeof next === "string" && next.startsWith("/dashboard") && !next.startsWith("//") ? next : undefined;
  const notice =
    (error ? NOTICES[error] : undefined) ??
    (reset === "success" ? "Your password has been reset. Sign in with your new password." : undefined);
  const user = await getSessionUser();
  if (user?.emailVerified && await isBootstrapAdmin(user.id)) redirect(target ?? "/dashboard");
  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <div className="relative hidden bg-pine-900 p-14 text-cream lg:flex lg:flex-col lg:justify-between">
        <Link href="/" className="font-display text-2xl font-semibold">← Back to the website</Link>
        <p className="display-2 max-w-md">Care for patients. Write for everyone.</p>
      </div>
      <div className="flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-sm">
          <h1 className="display-3">Dashboard sign in</h1>
          <p className="mt-3 text-muted-foreground">Enter your email and password to access the dashboard.</p>
          <div className="mt-8">
            <LoginForm notice={notice} next={target} />
          </div>
          <Link href="/" className="mt-10 inline-block text-sm text-muted-foreground underline lg:hidden">Back to the website</Link>
        </div>
      </div>
    </div>
  );
}
