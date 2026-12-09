import { createHmac } from "node:crypto";

/** The exact string a webhook signature covers: the timestamp, a dot, the body. */
function signedPayload(timestamp: number, body: string): string {
  return `${timestamp}.${body}`;
}

/** `v1=<hex hmac-sha256>` over `${timestamp}.${body}`. */
export function signPayload(secret: string, timestamp: number, body: string): string {
  const digest = createHmac("sha256", secret).update(signedPayload(timestamp, body)).digest("hex");
  return `v1=${digest}`;
}

/** The `X-Studio-Signature` value: `t=<timestamp>,v1=<hex>`. */
export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},${signPayload(secret, timestamp, body)}`;
}
