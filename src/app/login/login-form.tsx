"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { signIn, type LoginState } from "./actions";

export function LoginForm({ notice, next }: { notice?: string; next?: string }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, { ok: false, message: "" });
  return (
    <form action={action} className="grid gap-5">
      {next && <input type="hidden" name="next" value={next} />}
      {notice && <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">{notice}</p>}
      {state.message && <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">{state.message}</p>}
      <Field label="Email address" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="email" inputMode="email" required autoFocus />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <><Loader2 className="animate-spin" />Signing in</> : "Sign in"}
      </Button>
      <Link href="/forgot-password" className="text-center text-sm text-muted-foreground underline underline-offset-4">
        Forgot password?
      </Link>
    </form>
  );
}
