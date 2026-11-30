"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Loader2, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { sendPasswordReset, type ForgotPasswordState } from "./actions";

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState<ForgotPasswordState, FormData>(sendPasswordReset, {
    ok: false,
    message: "",
  });

  if (state.ok) {
    return (
      <div role="status" className="rounded-2xl bg-mint-100 p-6">
        <MailCheck className="size-8 text-pine-700" />
        <p className="mt-4 font-display text-2xl font-semibold">Check your email</p>
        <p className="mt-2 text-pine-800">{state.message}</p>
        <Link href="/login" className="mt-5 inline-block text-sm font-medium text-pine-800 underline underline-offset-4">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form action={action} className="grid gap-5">
      {state.message && (
        <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
          {state.message}
        </p>
      )}
      <Field label="Email address" htmlFor="email" hint="Only the dashboard administrator can receive a reset link.">
        <Input id="email" name="email" type="email" autoComplete="email" inputMode="email" required autoFocus />
      </Field>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <><Loader2 className="animate-spin" />Sending</> : "Send reset link"}
      </Button>
      <Link href="/login" className="text-center text-sm text-muted-foreground underline underline-offset-4">
        Back to sign in
      </Link>
    </form>
  );
}
