"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { CalendarDays, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { repurposeArticle } from "@/app/dashboard/social/actions";

/**
 * Turns a published article into social drafts on the calendar. The action
 * refuses unpublished articles too, so the button is disabled until then.
 */
export function RepurposeButton({ articleId, published }: { articleId: string; published: boolean }) {
  const [pending, start] = useTransition();
  const [created, setCreated] = useState(0);

  function run() {
    start(async () => {
      const result = await repurposeArticle(articleId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setCreated(result.postIds?.length ?? 0);
      toast.success(result.message ?? "Social drafts created");
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="outline" disabled={pending || !published} onClick={run}>
        {pending ? <Loader2 className="animate-spin" /> : <Share2 />}
        {pending ? "Drafting social posts…" : "Repurpose for social"}
      </Button>
      {!published && <p className="text-sm text-muted-foreground">Publish the article first.</p>}
      {created > 0 && (
        <Link
          href="/dashboard/social"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-coral-700 underline underline-offset-4 hover:text-coral-500"
        >
          <CalendarDays className="size-4" />
          {created} draft{created === 1 ? "" : "s"} in the calendar
        </Link>
      )}
    </div>
  );
}
