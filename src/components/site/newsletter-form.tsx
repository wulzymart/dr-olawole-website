"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { subscribeToNewsletter } from "@/app/actions/newsletter";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "done" } | { kind: "error"; message: string };

/**
 * Public sign-up. The action always answers success for an address already on
 * the list, so the message below is worded to fit both cases.
 */
export function NewsletterForm({ source, className }: { source: string; className?: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const inputId = `newsletter-email-${source}`;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setState({ kind: "sending" });
    try {
      const result = await subscribeToNewsletter({
        email: data.get("email"),
        honeypot: data.get("honeypot"),
        source,
      });
      if (result.ok) {
        form.reset();
        setState({ kind: "done" });
      } else {
        setState({ kind: "error", message: result.error });
      }
    } catch {
      setState({ kind: "error", message: "Something went wrong. Please try again." });
    }
  }

  if (state.kind === "done") {
    return (
      <p role="status" className={className}>
        Thank you. If that address still needs confirming, a confirmation link is on its way. Open it to finish subscribing.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className={className}>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="sr-only" htmlFor={inputId}>Email address</label>
        <Input
          id={inputId}
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          placeholder="you@example.com"
          maxLength={254}
          required
          className="sm:flex-1"
        />
        <div aria-hidden className="absolute left-[-9999px] top-auto size-px overflow-hidden">
          <input name="honeypot" tabIndex={-1} autoComplete="off" />
        </div>
        <Button type="submit" variant="coral" disabled={state.kind === "sending"}>
          {state.kind === "sending" ? <><Loader2 className="animate-spin" />Subscribing</> : "Subscribe"}
        </Button>
      </div>
      {state.kind === "error" && <p role="alert" className="mt-2 text-sm font-medium text-destructive">{state.message}</p>}
    </form>
  );
}
