import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { paymentEvents } from "@/lib/db/schema";
import { getSecret } from "@/lib/secrets";
import { hmacSha512Hex, safeEqual } from "@/lib/crypto";
import { settlePayment } from "@/lib/booking/core";
import { notifyDoctor } from "@/lib/notify/send";
import { paystackVerify } from "@/lib/payments/paystack";

export async function POST(request: Request) {
  const raw = await request.text(); // the signature covers the exact raw body
  const secret = await getSecret("paystack_secret");
  const signature = request.headers.get("x-paystack-signature") ?? "";
  if (!secret || !signature || !safeEqual(hmacSha512Hex(secret, raw), signature)) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }

  const event = JSON.parse(raw) as { event: string; data?: { reference?: string } };
  const reference = event.data?.reference ?? null;
  await getDb().insert(paymentEvents).values({ provider: "paystack", event_type: event.event, reference, payload: event });

  if (event.event === "charge.success" && reference) {
    // Confirm with Paystack directly rather than trusting the payload alone.
    let v;
    try {
      v = await paystackVerify(reference);
    } catch {
      // Provider unavailable: fail the webhook so Paystack redelivers it.
      return NextResponse.json({ error: "verification unavailable" }, { status: 502 });
    }
    if (v?.paid) {
      const settled = await settlePayment({ reference, provider: "paystack", paidAmountMinor: v.amountMinor, paidCurrency: v.currency, providerReference: v.providerReference });
      // A lost slot already alerts the doctor; anything else means money may have moved without a booking.
      if (!settled.ok && settled.reason !== "slot lost after payment") {
        await notifyDoctor(`Payment not settled: ${reference}`, `Paystack says this payment succeeded (${v.amountMinor} ${v.currency}) but it could not be matched to the booking: ${settled.reason}. Check the Paystack dashboard.`);
      }
    }
  }
  return NextResponse.json({ received: true });
}
