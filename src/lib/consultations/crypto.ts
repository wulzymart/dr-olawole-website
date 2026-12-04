import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

type Field = "note" | "draft" | "publication";

const format = "v1";
const keyIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;

function keyFor(id: string): Buffer {
  if (!keyIdPattern.test(id)) throw new Error("Invalid consultation key ID.");
  let configured: unknown;
  try {
    configured = JSON.parse(process.env.CONSULTATION_ENCRYPTION_KEYS ?? "null");
  } catch {
    throw new Error("Invalid consultation encryption key configuration.");
  }
  if (!configured || typeof configured !== "object" || Array.isArray(configured) || !Object.hasOwn(configured, id)) {
    throw new Error("Consultation encryption key is unavailable.");
  }
  const value = (configured as Record<string, unknown>)[id];
  if (typeof value !== "string" || !/^[a-zA-Z0-9+/]{43}=$/.test(value)) {
    throw new Error("Invalid consultation encryption key.");
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32 || key.toString("base64") !== value) {
    throw new Error("Invalid consultation encryption key.");
  }
  return key;
}

function associatedData(bookingId: string, field: Field, keyId: string): Buffer {
  return Buffer.from(JSON.stringify(["consultation-records", format, keyId, bookingId.toLowerCase(), field]));
}

function decode(value: string): Buffer {
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) throw new Error("Invalid consultation ciphertext.");
  return decoded;
}

export function seal(bookingId: string, field: Field, plaintext: string): string {
  const keyId = process.env.CONSULTATION_ENCRYPTION_ACTIVE_KEY_ID ?? "";
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(keyId), nonce);
  cipher.setAAD(associatedData(bookingId, field, keyId));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [
    format, keyId, nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url"),
  ].join(".");
}

export function open(bookingId: string, field: Field, envelope: string): string {
  const parts = envelope.split(".");
  const [version, keyId, nonceValue, tagValue, encrypted] = parts;
  if (parts.length !== 5 || version !== format) throw new Error("Invalid consultation ciphertext.");
  const nonce = decode(nonceValue);
  const tag = decode(tagValue);
  if (nonce.length !== 12 || tag.length !== 16) throw new Error("Invalid consultation ciphertext.");
  const decipher = createDecipheriv("aes-256-gcm", keyFor(keyId), nonce, { authTagLength: 16 });
  decipher.setAAD(associatedData(bookingId, field, keyId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(decode(encrypted)), decipher.final()]).toString("utf8");
}
