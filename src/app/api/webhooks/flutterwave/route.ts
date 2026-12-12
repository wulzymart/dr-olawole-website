import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { paymentEvents } from "@/lib/db/schema";
import { getSecret } from "@/lib/secrets";
import { safeEqual } from "@/lib/crypto";
import { settlePayment } from "@/lib/booking/core";
import { notifyDoctor } from "@/lib/notify/send";
import { flutterwaveVerifyByReference } from "@/lib/payments/flutterwave";

export async function POST(request: Request) {
  const hash = await getSecret("flutterwave_webhook_hash");
  const sent = request.headers.get("verif-hash") ?? "";
  if (!hash || !sent || !safeEqual(hash, sent)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  const event = (await request.json()) as { event?: string; data?: { tx_ref?: string; status?: string } };
  const reference = event.data?.tx_ref ?? null;
  await getDb().insert(paymentEvents).values({ provider: "flutterwave", event_type: event.event, reference, payload: event });

  if (reference) {
    let v;
    try {
      v = await flutterwaveVerifyByReference(reference);
    } catch {
      // Provider unavailable: fail the webhook so Flutterwave redelivers it.
      return NextResponse.json({ error: "verification unavailable" }, { status: 502 });
    }
    if (v?.paid) {
      const settled = await settlePayment({ reference, provider: "flutterwave", paidAmountMinor: v.amountMinor, paidCurrency: v.currency, providerReference: v.providerReference });
      // A lost slot already alerts the doctor; anything else means money may have moved without a booking.
      if (!settled.ok && settled.reason !== "slot lost after payment") {
        await notifyDoctor(`Payment not settled: ${reference}`, `Flutterwave says this payment succeeded (${v.amountMinor} ${v.currency}) but it could not be matched to the booking: ${settled.reason}. Check the Flutterwave dashboard.`);
      }
    }
  }
  return NextResponse.json({ received: true });
}
