import { createHash, randomBytes } from "node:crypto";

/** S256 challenge: base64url(sha256(verifier)), per RFC 7636. */
export function challengeFor(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A fresh 43-character verifier from the RFC 7636 unreserved alphabet. */
export function newCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}
