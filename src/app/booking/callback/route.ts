import { NextResponse, type NextRequest } from "next/server";
import { getBookingByToken, settlePayment } from "@/lib/booking/core";
import { paystackVerify } from "@/lib/payments/paystack";
import { flutterwaveVerifyByReference } from "@/lib/payments/flutterwave";
import { siteUrl } from "@/lib/site-url";

/**
 * The patient lands here after paying. We never trust the redirect: the
 * provider is asked directly, then the patient is sent to their booking.
 */
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const provider = q.get("provider");
  const token = q.get("t") ?? "";
  // Paystack sends `reference`/`trxref`; Flutterwave sends `tx_ref`.
  const reference = q.get("reference") || q.get("trxref") || q.get("tx_ref") || "";
  if (!reference || !token) return NextResponse.redirect(`${siteUrl()}/book`);
  const booking = await getBookingByToken(reference, token);
  if (!booking) return NextResponse.redirect(`${siteUrl()}/book`);

  try {
    if (provider === "paystack" && booking.payment_method === provider) {
      const v = await paystackVerify(reference);
      if (v?.paid) await settlePayment({ reference, provider: "paystack", paidAmountMinor: v.amountMinor, paidCurrency: v.currency, providerReference: v.providerReference });
    } else if (provider === "flutterwave" && booking.payment_method === provider) {
      const v = await flutterwaveVerifyByReference(reference);
      if (v?.paid) await settlePayment({ reference, provider: "flutterwave", paidAmountMinor: v.amountMinor, paidCurrency: v.currency, providerReference: v.providerReference });
    }
  } catch {
    console.error("Payment callback verification failed.");
  }
  return NextResponse.redirect(`${siteUrl()}/booking/${encodeURIComponent(reference)}?t=${encodeURIComponent(token)}`);
}
