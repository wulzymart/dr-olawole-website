"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AudioLines, Loader2 } from "lucide-react";
import { saveBrandVoice } from "@/app/dashboard/assistant/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

const MAX_BRAND_VOICE = 4000;

/**
 * Edits the brand voice the assistant writes in. The saved text arrives as a
 * plain string from the server page; the dialog only opens with a fresh copy so
 * a refresh after saving is picked up.
 */
export function BrandVoiceDialog({ voice }: { voice: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(voice);
  const [error, setError] = useState<string | null>(null);
  const [saving, startTransition] = useTransition();

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) {
      setValue(voice);
      setError(null);
    }
  }

  function save() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await saveBrandVoice(value);
        if (!result.ok) {
          setError(result.error ?? "Could not save the brand voice. Try again.");
          return;
        }
        setOpen(false);
        router.refresh();
      } catch {
        setError("Could not save the brand voice. Try again.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <AudioLines aria-hidden /> Brand voice
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Brand voice</DialogTitle>
          <DialogDescription>
            Describe how you write: tone, words you use, words you avoid. The assistant follows this in
            every reply.
          </DialogDescription>
        </DialogHeader>
        <Field
          label="Your voice"
          htmlFor="brand-voice"
          hint={`${value.length} of ${MAX_BRAND_VOICE} characters. Leave it empty to remove it.`}
          error={error ?? undefined}
        >
          <Textarea
            id="brand-voice"
            value={value}
            rows={6}
            maxLength={MAX_BRAND_VOICE}
            disabled={saving}
            aria-describedby={error ? "brand-voice-error" : "brand-voice-hint"}
            aria-invalid={error ? true : undefined}
            placeholder="Warm, direct, first person. Short sentences. No hype."
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={saving}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" aria-hidden />}
            Save voice
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
