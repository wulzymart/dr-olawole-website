"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { sendSpeakingEnquiry } from "@/app/actions/speaking";

type State = { kind: "idle" } | { kind: "sending" } | { kind: "done" } | { kind: "error"; message: string };

/**
 * Public speaking enquiry. The hidden `honeypot` field is never autofilled:
 * people never see it, and the action drops anything that fills it.
 */
export function SpeakingEnquiryForm({ email }: { email: string }) {
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setState({ kind: "sending" });
    try {
      const result = await sendSpeakingEnquiry({
        name: data.get("name"),
        email: data.get("email"),
        organisation: data.get("organisation"),
        topic: data.get("topic"),
        message: data.get("message"),
        honeypot: data.get("honeypot"),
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
      <p role="status" className="rounded-2xl border border-border bg-white p-6">
        Thank you. Your enquiry is on its way, and a reply will come to the email address you gave.
      </p>
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <label htmlFor="speaking-name" className="text-sm font-semibold">Your name</label>
          <Input id="speaking-name" name="name" autoComplete="name" maxLength={120} required />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="speaking-email" className="text-sm font-semibold">Email</label>
          <Input id="speaking-email" name="email" type="email" inputMode="email" autoComplete="email" maxLength={254} required />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="speaking-organisation" className="text-sm font-semibold">Organisation <span className="font-normal text-muted-foreground">(optional)</span></label>
          <Input id="speaking-organisation" name="organisation" autoComplete="organization" maxLength={160} />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor="speaking-topic" className="text-sm font-semibold">Topic <span className="font-normal text-muted-foreground">(optional)</span></label>
          <Input id="speaking-topic" name="topic" maxLength={160} />
        </div>
      </div>
      <div className="grid gap-1.5">
        <label htmlFor="speaking-message" className="text-sm font-semibold">What would you like me to speak about?</label>
        <Textarea id="speaking-message" name="message" rows={6} minLength={20} maxLength={4000} required />
      </div>
      <div aria-hidden className="absolute left-[-9999px] top-auto size-px overflow-hidden">
        <input name="honeypot" tabIndex={-1} autoComplete="off" />
      </div>
      {state.kind === "error" && <p role="alert" className="text-sm font-medium text-destructive">{state.message}</p>}
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" variant="coral" size="lg" disabled={state.kind === "sending"}>
          {state.kind === "sending" ? <><Loader2 className="animate-spin" />Sending</> : "Send enquiry"}
        </Button>
        {email && (
          <p className="text-sm text-muted-foreground">
            Or email me directly at <a className="font-semibold text-foreground underline" href={`mailto:${email}`}>{email}</a>.
          </p>
        )}
      </div>
    </form>
  );
}
