"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CreditCard, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { releaseHold, resumePayment } from "@/app/actions/booking";
import type { PaymentMethod } from "@/lib/types";

/** Retry or abandon the payment for a booking that is still holding its time. */
export function ResumePayment({ reference, token, method, methodLabel }: {
  reference: string;
  token: string;
  method: PaymentMethod;
  methodLabel: string;
}) {
  const [pending, start] = useTransition();
  const router = useRouter();

  function pay() {
    start(async () => {
      const r = await resumePayment({ reference, token, method });
      if (r.ok) window.location.assign(r.redirect);
      else toast.error(r.error);
    });
  }

  function release() {
    start(async () => {
      const r = await releaseHold(reference, token);
      if (r.ok) router.push("/book");
      else toast.error(r.error);
    });
  }

  return (
    <div className="flex flex-wrap gap-3">
      <Button size="lg" variant="coral" disabled={pending} onClick={pay}>
        {pending ? <Loader2 className="animate-spin" /> : <CreditCard />} Pay now with {methodLabel}
      </Button>
      <Button size="lg" variant="outline" disabled={pending} onClick={release}>
        Release this time
      </Button>
    </div>
  );
}
