/** Client-safe labels for the keys stored by secrets.ts. */
export const SECRET_KEYS = {
  paystack_secret: { label: "Paystack secret key", group: "paystack", placeholder: "sk_live_..." },
  flutterwave_secret: { label: "Flutterwave secret key", group: "flutterwave", placeholder: "FLWSECK-..." },
  flutterwave_webhook_hash: { label: "Flutterwave webhook secret hash", group: "flutterwave", placeholder: "Your secret hash" },
  resend_api_key: { label: "Resend API key", group: "email", placeholder: "re_..." },
  email_from: { label: "Send emails from", group: "email", placeholder: "Dr Olawole <hello@yourdomain.com>" },
  whatsapp_token: { label: "WhatsApp Cloud API access token", group: "whatsapp", placeholder: "EAAG..." },
  whatsapp_phone_id: { label: "WhatsApp phone number ID", group: "whatsapp", placeholder: "1234567890" },
  whatsapp_template: { label: "WhatsApp message template name", group: "whatsapp", placeholder: "booking_update" },
  opencode_zen_api_key: { label: "OpenCode Zen API key", group: "ai", placeholder: "Your OpenCode Zen API key" },
  opencode_go_api_key: { label: "OpenCode Go API key", group: "ai", placeholder: "Your OpenCode Go API key" },
  openrouter_api_key: { label: "OpenRouter API key", group: "ai", placeholder: "sk-or-..." },
  google_client_id: { label: "Google OAuth client ID", group: "google", placeholder: "1234567890-abc.apps.googleusercontent.com" },
  google_client_secret: { label: "Google OAuth client secret", group: "google", placeholder: "GOCSPX-..." },
  google_refresh_token: { label: "Google refresh token (set automatically on connect)", group: "google", placeholder: "Stored automatically — never paste here" },
  google_access_token: { label: "Google access token cache (set automatically)", group: "google", placeholder: "Stored automatically — never paste here" },
  composio_api_key: { label: "Composio API key", group: "social", placeholder: "Your Composio API key" },
  hermes_api_key: { label: "Hermes API key", group: "assistant", placeholder: "API_SERVER_KEY from ~/.hermes/.env" },
} as const;

export type SecretKey = keyof typeof SECRET_KEYS;
