import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { signPayload, signatureHeader } from "./sign";

it("signs the timestamp and body together", () => {
  const body = "{\"a\":1}";
  expect(signPayload("secret", 1700000000, body)).toBe("v1=" + createHmac("sha256", "secret").update(`1700000000.${body}`).digest("hex"));
  expect(signPayload("secret", 1700000000, body)).not.toBe(signPayload("secret", 1700000001, body));
});

it("sends the timestamp next to the signature so a replay can be rejected", () => {
  const body = "{\"a\":1}";
  expect(signatureHeader("secret", 1700000000, body)).toBe(`t=1700000000,${signPayload("secret", 1700000000, body)}`);
});
