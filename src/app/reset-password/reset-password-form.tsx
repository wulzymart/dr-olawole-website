"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { updatePassword, type ResetPasswordState } from "./actions";

export function ResetPasswordForm() {
  const [state, action, pending] = useActionState<ResetPasswordState, FormData>(updatePassword, {
    ok: false,
    message: "",
  });

  return (
    <form action={action} className="grid gap-5">
      {state.message && (
        <p role="alert" className="rounded-xl bg-amber-100 p-4 text-sm text-amber-900">
          {state.message}
        </p>
      )}
      <Field label="New password" htmlFor="password" hint="At least 12 characters.">
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={72}
          required
          autoFocus
        />
      </Field>
      <Field label="Confirm new password" htmlFor="confirmation">
        <Input
          id="confirmation"
          name="confirmation"
          type="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={72}
          required
        />
      </Field>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? <><Loader2 className="animate-spin" />Saving</> : "Save new password"}
      </Button>
      <Link
        href="/forgot-password"
        className="text-center text-sm text-muted-foreground underline underline-offset-4"
      >
        Request another reset link
      </Link>
    </form>
  );
}
