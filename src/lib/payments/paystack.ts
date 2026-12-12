import "server-only";
import { getSecret } from "../secrets";

const API = "https://api.paystack.co";

export async function paystackInitialize(args: {
  email: string;
  amountMinor: number;
  currency: string;
  reference: string;
  callbackUrl: string;
  metadata?: Record<string, unknown>;
}): Promise<{ authorizationUrl: string }> {
  const key = await getSecret("paystack_secret");
  if (!key) throw new Error("Paystack is not configured.");
  const res = await fetch(`${API}/transaction/initialize`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: args.email,
      amount: args.amountMinor,
      currency: args.currency,
      reference: args.reference,
      callback_url: args.callbackUrl,
      metadata: args.metadata,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.status) throw new Error(json.message || "Paystack could not start the payment.");
  return { authorizationUrl: json.data.authorization_url as string };
}

export async function paystackVerify(reference: string) {
  const key = await getSecret("paystack_secret");
  if (!key) throw new Error("Paystack is not configured.");
  const res = await fetch(`${API}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: "no-store",
  });
  const json = await res.json();
  // 400/404 = Paystack does not know this reference; anything else is a provider fault worth retrying.
  if (!res.ok) {
    if (res.status === 400 || res.status === 404) return null;
    throw new Error(`Paystack verify failed (${res.status}).`);
  }
  if (!json.status) return null;
  return {
    paid: json.data.status === "success",
    amountMinor: Number(json.data.amount),
    currency: json.data.currency as string,
    reference: json.data.reference as string,
    providerReference: String(json.data.id ?? json.data.reference),
  };
}

/**
 * Refunds a settled Paystack transaction. Minor units, same as verify.
 * Never throws and never logs: a failure (refused, unconfigured, offline)
 * resolves `{ ok: false }` so the caller can fall back to a manual refund.
 */
export async function paystackRefund(args: { reference: string; amountMinor: number }): Promise<{ ok: boolean; providerRef?: string }> {
  try {
    const key = await getSecret("paystack_secret");
    if (!key) return { ok: false };
    const res = await fetch(`${API}/refund`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ transaction: args.reference, amount: args.amountMinor }),
    });
    const json = await res.json();
    if (!res.ok || !json || !json.status) return { ok: false };
    const ref = json.data?.id ?? json.data?.reference ?? args.reference;
    return { ok: true, providerRef: String(ref) };
  } catch {
    return { ok: false };
  }
}
