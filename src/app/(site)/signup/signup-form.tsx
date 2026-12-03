"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Loader2, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { signInPatient, signUpPatient, type PatientAuthState } from "./actions";

export function SignupForm({ next }: { next: string }) {
  const [signUpState, signUpAction, signUpPending] = useActionState<PatientAuthState, FormData>(signUpPatient, {
    ok: false,
    message: "",
  });
  const [signInState, signInAction, signInPending] = useActionState<PatientAuthState, FormData>(signInPatient, {
    ok: false,
    message: "",
  });

  if (signUpState.ok) {
    return (
      <div role="status" className="rounded-2xl bg-mint-100 p-6">
        <MailCheck className="size-8 text-pine-700" />
        <p className="mt-4 font-display text-2xl font-semibold">Check your email</p>
        <p className="mt-2 text-pine-800">{signUpState.message}</p>
        <p className="mt-3 text-sm text-pine-800">
          Once you click the confirmation link, any bookings you made with this email will appear in your account.
        </p>
        <Link href="/book" className="mt-5 inline-block text-sm font-medium text-pine-800 underline underline-offset-4">
          Back to booking
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-10">
      <form action={signUpAction} className="grid gap-5">
        <input type="hidden" name="next" value={next} />
        <h2 className="font-display text-xl font-semibold">Create your account</h2>
        {signUpState.message && (
          <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
            {signUpState.message}
          </p>
        )}
        <Field label="Full name" htmlFor="signup-name" hint="Saved to your patient profile.">
          <Input id="signup-name" name="name" type="text" autoComplete="name" />
        </Field>
        <Field label="Email address" htmlFor="signup-email">
          <Input id="signup-email" name="email" type="email" autoComplete="email" inputMode="email" required autoFocus />
        </Field>
        <Field label="Password" htmlFor="signup-password" hint="At least 8 characters.">
          <Input id="signup-password" name="password" type="password" autoComplete="new-password" required minLength={8} />
        </Field>
        <Button type="submit" size="lg" disabled={signUpPending}>
          {signUpPending ? <><Loader2 className="animate-spin" />Creating account</> : "Create account"}
        </Button>
      </form>

      <div className="flex items-center gap-4 text-sm text-muted-foreground" aria-hidden="true">
        <span className="h-px flex-1 bg-border" />
        <span>Already have an account?</span>
        <span className="h-px flex-1 bg-border" />
      </div>

      <form action={signInAction} className="grid gap-5">
        <input type="hidden" name="next" value={next} />
        <h2 className="font-display text-xl font-semibold">Sign in</h2>
        {signInState.message && (
          <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
            {signInState.message}
          </p>
        )}
        <Field label="Email address" htmlFor="signin-email">
          <Input id="signin-email" name="email" type="email" autoComplete="email" inputMode="email" required />
        </Field>
        <Field label="Password" htmlFor="signin-password">
          <Input id="signin-password" name="password" type="password" autoComplete="current-password" required />
        </Field>
        <Button type="submit" size="lg" variant="outline" disabled={signInPending}>
          {signInPending ? <><Loader2 className="animate-spin" />Signing in</> : "Sign in"}
        </Button>
        <Link href="/forgot-password" className="text-center text-sm text-muted-foreground underline underline-offset-4">
          Forgot password?
        </Link>
      </form>
    </div>
  );
}
