"use server";

import { ensureDefaultAdmin } from "@/lib/auth-bootstrap";
import { isValidEmail, normaliseEmail } from "@/lib/auth-validation";
import { sendAuthEmail } from "@/lib/notify/send";
import { claimPasswordResetRequest } from "@/lib/password-reset-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { siteUrl } from "@/lib/utils";

export type ForgotPasswordState = { ok: boolean; message: string };

const GENERIC_MESSAGE =
  "If that is the administrator address, a password-reset link is on its way. Check your inbox.";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resetEmail(link: string) {
  return {
    subject: "Reset your dashboard password",
    html: [
      "<p>Use the link below to choose a new password for your dashboard account.</p>",
      `<p><a href="${escapeHtml(link)}">Choose a new password</a></p>`,
      "<p>This link expires after a short time and can only be used once. If you did not request it, you can ignore this email.</p>",
    ].join(""),
    text: [
      "Use this link to choose a new password for your dashboard account:",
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
    const bootstrap = await ensureDefaultAdmin();
    if (!bootstrap.ok) {
      console.error("Password reset request failed: bootstrap unavailable.");
      return { ok: true, message: GENERIC_MESSAGE };
    }
    if (email !== normaliseEmail(bootstrap.email)) {
      return { ok: true, message: GENERIC_MESSAGE };
    }

    const claim = await claimPasswordResetRequest(bootstrap.userId);
    if (claim !== "allowed") {
      if (claim === "error") console.error("Password reset request limit check failed.");
      return { ok: true, message: GENERIC_MESSAGE };
    }

    const { data, error } = await createAdminClient().auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: `${siteUrl()}/auth/callback` },
    });
    const properties = data.properties;
    if (
      error ||
      !properties ||
      properties.verification_type !== "recovery" ||
      !properties.hashed_token
    ) {
      console.error("Password reset request failed.");
      return { ok: true, message: GENERIC_MESSAGE };
    }

    const callback = new URL("/auth/callback", siteUrl());
    callback.searchParams.set("token_hash", properties.hashed_token);
    callback.searchParams.set("type", "recovery");
    const message = resetEmail(callback.toString());
    const delivered = await sendAuthEmail(email, message.subject, message.html, message.text);
    if (!delivered.ok) console.error("Password reset email delivery failed.");
  } catch {
    console.error("Password reset request failed.");
  }

  return { ok: true, message: GENERIC_MESSAGE };
}
