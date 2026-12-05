import type { Metadata } from "next";
import Link from "next/link";
import { LogOut } from "lucide-react";
import { getSite } from "@/lib/data";
import { initials } from "@/lib/utils";
import { endSession, getSessionUser } from "@/lib/auth";
import { redirect } from "next/navigation";

export const metadata: Metadata = { title: "My appointments", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

async function signOut() {
  "use server";
  await endSession();
  redirect("/signup");
}

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  // Each page enforces its own destination-aware patient guard.
  if (!user?.emailVerified) return children;
  const site = await getSite();

  return (
    <div className="min-h-dvh bg-paper">
      <header className="border-b border-border bg-white">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <Link href="/account" className="flex items-center gap-3">
            <span className="grid size-10 place-items-center rounded-full bg-pine-900 font-display text-lg font-semibold text-cream">
              {initials(site.short_name)}
            </span>
            <span className="leading-tight">
              <span className="block font-display text-lg font-semibold">My appointments</span>
              <span className="block max-w-55 truncate text-xs text-muted-foreground">{user.email}</span>
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <Link href="/book" className="rounded-full px-4 py-2 text-sm font-semibold text-pine-900 hover:bg-mint-100">
              Book again
            </Link>
            <form action={signOut}>
              <button className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-pine-900 hover:bg-mint-100">
                <LogOut className="size-4" aria-hidden /> Sign out
              </button>
            </form>
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8">
        {children}
      </main>
    </div>
  );
}
