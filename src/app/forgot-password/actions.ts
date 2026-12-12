"use server";

import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { sendAuthEmail } from "@/lib/notify/send";
import { claimPasswordResetRequest } from "@/lib/password-reset-limit";
import { findUserIdByEmail, issueRecoveryLink } from "@/lib/recovery-grant";
import { siteUrl } from "@/lib/site-url";

export type ForgotPasswordState = { ok: boolean; message: string };

const GENERIC_MESSAGE =
  "If an account exists for that address, a password-reset link is on its way. Check your inbox.";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resetEmail(link: string) {
  return {
    subject: "Reset your password",
    html: [
      "<p>Use the link below to choose a new password for your account.</p>",
      `<p><a href="${escapeHtml(link)}">Choose a new password</a></p>`,
      "<p>This link expires after a short time and can only be used once. If you did not request it, you can ignore this email.</p>",
    ].join(""),
    text: [
      "Use this link to choose a new password for your account:",
      "",
      link,
      "",
      "This link expires after a short time and can only be used once. If you did not request it, you can ignore this email.",
    ].join("\n"),
  };
}

export async function sendPasswordReset(
  _: ForgotPasswordState,
  formData: FormData,
): Promise<ForgotPasswordState> {
  const email = normaliseEmail(String(formData.get("email") ?? ""));
  if (!isValidEmail(email)) return { ok: false, message: "Enter a valid email address." };

  try {
    const userId = await findUserIdByEmail(email);
    if (!userId) {
      return { ok: true, message: GENERIC_MESSAGE };
    }

    const claim = await claimPasswordResetRequest(userId);
    if (claim !== "allowed") {
      if (claim === "error") console.error("Password reset request limit check failed.");
      return { ok: true, message: GENERIC_MESSAGE };
    }

    const token = await issueRecoveryLink(userId);
    const callback = new URL("/auth/callback", siteUrl());
    callback.searchParams.set("token", token);
    callback.searchParams.set("type", "recovery");
    const message = resetEmail(callback.toString());
    const delivered = await sendAuthEmail(email, message.subject, message.html, message.text);
    if (!delivered.ok) console.error("Password reset email delivery failed.");
  } catch {
    console.error("Password reset request failed.");
  }

  return { ok: true, message: GENERIC_MESSAGE };
}
