"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Check, ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Field } from "@/components/ui/field";
import { RichEditor, type EditorValue } from "@/components/editor/rich-editor";
import {
  disconnectGoogleAction,
  getGoogleStatusAction,
  removeSecret,
  saveBookingRules,
  saveNotifications,
  savePayments,
  saveProfile,
  saveSecrets,
  type ActionResult,
} from "@/app/dashboard/actions";
import { uploadMedia } from "@/lib/upload";
import { SECRET_KEYS, type SecretKey } from "@/lib/secrets-meta";
import type { PrivateSettings, SiteSettings } from "@/lib/types";

export function useSave() {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionResult>) =>
    start(async () => {
      const r = await fn();
      if (r.ok) toast.success(r.message ?? "Saved");
      else toast.error(r.error);
    });
  return { pending, run };
}

function SaveButton({ pending, children = "Save changes" }: { pending: boolean; children?: React.ReactNode }) {
  return (
    <Button type="submit" disabled={pending}>
      {pending ? <Loader2 className="animate-spin" /> : null} {children}
    </Button>
  );
}

/** Repeating group of small forms (credentials, experience, ...). */
function ListEditor<T extends Record<string, string>>({
  label,
  items,
  onChange,
  fields,
  blank,
}: {
  label: string;
  items: T[];
  onChange: (v: T[]) => void;
  fields: { key: keyof T & string; label: string; long?: boolean }[];
  blank: T;
}) {
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-1 font-display text-xl font-semibold">{label}</legend>
      {items.map((it, i) => (
        <div key={i} className="grid gap-3 rounded-xl border p-4">
          {fields.map((f) => (
            <div key={f.key} className="grid gap-1.5">
              <Label htmlFor={`${label}-${i}-${f.key}`} className="text-sm">{f.label}</Label>
              {f.long ? (
                <Textarea id={`${label}-${i}-${f.key}`} rows={3} value={it[f.key]} onChange={(e) => onChange(items.map((x, xi) => (xi === i ? { ...x, [f.key]: e.target.value } : x)))} />
              ) : (
                <Input id={`${label}-${i}-${f.key}`} value={it[f.key]} onChange={(e) => onChange(items.map((x, xi) => (xi === i ? { ...x, [f.key]: e.target.value } : x)))} />
              )}
            </div>
          ))}
          <Button type="button" variant="ghost" size="sm" className="w-fit text-destructive" onClick={() => onChange(items.filter((_, xi) => xi !== i))}>
            <Trash2 /> Remove
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" className="w-fit" onClick={() => onChange([...items, { ...blank }])}>
        <Plus /> Add
      </Button>
    </fieldset>
  );
}

const SOCIALS = ["instagram", "youtube", "tiktok", "facebook", "linkedin", "x"] as const;

export function ProfileForm({ site }: { site: SiteSettings }) {
  const { pending, run } = useSave();
  const [s, setS] = useState({
    ...site,
    mdcn_number: site.mdcn_number ?? "",
    photo_url: site.photo_url ?? "",
    contact_email: site.contact_email ?? "",
    phone: site.phone ?? "",
    whatsapp_number: site.whatsapp_number ?? "",
    location: site.location ?? "",
    seo_description: site.seo_description ?? "",
  });
  const about = useRef<EditorValue>({ html: site.about_html, json: null });
  const [uploading, setUploading] = useState(false);
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => setS((p) => ({ ...p, [k]: v }));
  const text = (k: keyof typeof s, label: string, opts: { hint?: string; long?: boolean; type?: string } = {}) => (
    <Field label={label} htmlFor={`p-${k}`} hint={opts.hint}>
      {opts.long ? (
        <Textarea id={`p-${k}`} rows={3} value={String(s[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} />
      ) : (
        <Input id={`p-${k}`} type={opts.type} value={String(s[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} />
      )}
    </Field>
  );

  return (
    <form
      className="grid max-w-3xl gap-10"
      onSubmit={(e) => {
        e.preventDefault();
        run(() =>
          saveProfile({
            ...s,
            about_html: about.current.html,
            mdcn_number: s.mdcn_number || null,
            photo_url: s.photo_url || null,
            contact_email: s.contact_email || null,
            phone: s.phone || null,
            whatsapp_number: s.whatsapp_number || null,
            location: s.location || null,
            seo_description: s.seo_description || null,
          }),
        );
      }}
    >
      <section className="grid gap-5">
        <h3 className="font-display text-xl font-semibold">Who you are</h3>
        <div className="grid gap-5 sm:grid-cols-2">
          {text("doctor_name", "Full name")}
          {text("short_name", "Short name", { hint: "Used in greetings and the header" })}
          {text("post_nominals", "Letters after your name", { hint: "For example MBBS" })}
          {text("mdcn_number", "Licence number (optional)")}
        </div>
        {text("specialty", "Specialty line")}
        {text("headline", "Headline on the home page")}
        {text("tagline", "Short line under the headline", { long: true })}
        {text("short_bio", "Short bio", { long: true, hint: "A few sentences shown on the home page" })}
        <div className="grid gap-2">
          <Label>Photo</Label>
          <div className="flex flex-wrap items-center gap-3">
            {s.photo_url && (
              // eslint-disable-next-line @next/next/no-img-element -- user-supplied remote preview; next/image would need every host configured
              <img src={s.photo_url} alt="" className="size-16 rounded-full object-cover" />
            )}
            <label className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm font-semibold hover:bg-mint-50">
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />} Upload photo
              <input
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setUploading(true);
                  try {
                    set("photo_url", await uploadMedia(f, "profile"));
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : "Upload failed");
                  } finally {
                    setUploading(false);
                  }
                }}
              />
            </label>
          </div>
        </div>
      </section>

      <section className="grid gap-5">
        <h3 className="font-display text-xl font-semibold">About page</h3>
        <RichEditor initialHtml={site.about_html} onChange={(v) => (about.current = v)} folder="about" minHeight="18rem" />
        <ListEditor label="Credentials and awards" items={s.credentials} onChange={(v) => set("credentials", v)} fields={[{ key: "title", label: "Title" }, { key: "detail", label: "Detail" }]} blank={{ title: "", detail: "" }} />
        <ListEditor label="Experience" items={s.experience} onChange={(v) => set("experience", v)} fields={[{ key: "role", label: "Role" }, { key: "place", label: "Place" }, { key: "period", label: "Period" }, { key: "summary", label: "Summary", long: true }]} blank={{ role: "", place: "", period: "", summary: "" }} />
        <ListEditor label="Education and training" items={s.education} onChange={(v) => set("education", v)} fields={[{ key: "title", label: "Qualification" }, { key: "place", label: "Institution" }, { key: "year", label: "Year" }]} blank={{ title: "", place: "", year: "" }} />
        <ListEditor label="Areas of interest" items={s.interests} onChange={(v) => set("interests", v)} fields={[{ key: "title", label: "Title" }, { key: "detail", label: "Detail" }]} blank={{ title: "", detail: "" }} />
        <ListEditor label="Approach to care" items={s.approach} onChange={(v) => set("approach", v)} fields={[{ key: "title", label: "Title" }, { key: "detail", label: "Detail" }]} blank={{ title: "", detail: "" }} />
        <Field label="Speaking and engagements" htmlFor="p-eng" hint="One per line">
          <Textarea id="p-eng" rows={5} value={s.engagements.join("\n")} onChange={(e) => set("engagements", e.target.value.split("\n").filter((l) => l.trim()))} />
        </Field>
      </section>

      <section className="grid gap-5">
        <h3 className="font-display text-xl font-semibold">Speaking</h3>
        <p className="text-sm text-muted-foreground">
          What appears on the public speaking page, and where enquiries are sent.
        </p>
        <ListEditor
          label="Speaking topics"
          items={s.speaking.topics}
          onChange={(v) => set("speaking", { ...s.speaking, topics: v })}
          fields={[{ key: "title", label: "Topic" }, { key: "detail", label: "What you cover", long: true }]}
          blank={{ title: "", detail: "" }}
        />
        <Field label="Formats" htmlFor="p-speaking-formats" hint="One per line, for example keynote, workshop, panel">
          <Textarea
            id="p-speaking-formats"
            rows={3}
            value={s.speaking.formats.join("\n")}
            onChange={(e) => set("speaking", { ...s.speaking, formats: e.target.value.split("\n").map((l) => l.trim()).filter(Boolean) })}
          />
        </Field>
        <Field label="Past engagements" htmlFor="p-speaking-past" hint="One per line">
          <Textarea
            id="p-speaking-past"
            rows={4}
            value={s.speaking.past.join("\n")}
            onChange={(e) => set("speaking", { ...s.speaking, past: e.target.value.split("\n").map((l) => l.trim()).filter(Boolean) })}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Media kit link" htmlFor="p-speaking-kit" hint="A full link, or leave empty">
            <Input
              id="p-speaking-kit"
              type="url"
              value={s.speaking.media_kit_url ?? ""}
              onChange={(e) => set("speaking", { ...s.speaking, media_kit_url: e.target.value })}
            />
          </Field>
          <Field label="Enquiry email" htmlFor="p-speaking-email" hint="Where speaking enquiries go. Falls back to your contact email.">
            <Input
              id="p-speaking-email"
              type="email"
              value={s.speaking.enquiry_email ?? ""}
              onChange={(e) => set("speaking", { ...s.speaking, enquiry_email: e.target.value })}
            />
          </Field>
        </div>
      </section>

      <section className="grid gap-5">
        <h3 className="font-display text-xl font-semibold">Contact and links</h3>
        <div className="grid gap-5 sm:grid-cols-2">
          {text("contact_email", "Email for booking alerts", { type: "email" })}
          {text("location", "Location")}
          {text("phone", "Phone number")}
          {text("whatsapp_number", "WhatsApp number")}
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {SOCIALS.map((k) => (
            <Field key={k} label={`${k[0].toUpperCase()}${k.slice(1)} link`} htmlFor={`soc-${k}`}>
              <Input id={`soc-${k}`} inputMode="url" value={s.socials[k] ?? ""} onChange={(e) => set("socials", { ...s.socials, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        {text("seo_description", "Site description for search engines", { long: true })}
        {text("timezone", "Your time zone", { hint: "For example Africa/Lagos. Your hours and bookings use this." })}
      </section>

      <div><SaveButton pending={pending} /></div>
    </form>
  );
}

export function BookingRulesForm({ priv }: { priv: PrivateSettings }) {
  const { pending, run } = useSave();
  const [v, setV] = useState({
    buffer_minutes: String(priv.buffer_minutes),
    min_notice_hours: String(priv.min_notice_hours),
    max_advance_days: String(priv.max_advance_days),
    hold_minutes: String(priv.hold_minutes),
    default_meet_url: priv.default_meet_url ?? "",
    phone_instructions: priv.phone_instructions ?? "",
  });
  const num = (k: keyof typeof v, label: string, hint: string) => (
    <Field label={label} htmlFor={`r-${k}`} hint={hint}>
      <Input id={`r-${k}`} type="number" min={0} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
    </Field>
  );
  return (
    <form
      className="grid max-w-3xl gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        run(() =>
          saveBookingRules({
            buffer_minutes: Number(v.buffer_minutes),
            min_notice_hours: Number(v.min_notice_hours),
            max_advance_days: Number(v.max_advance_days),
            hold_minutes: Number(v.hold_minutes),
            default_meet_url: v.default_meet_url || null,
            phone_instructions: v.phone_instructions || null,
          }),
        );
      }}
    >
      <p className="rounded-xl bg-mint-100 px-4 py-3 text-sm font-medium">Start times step every 15 minutes.</p>
      <div className="grid gap-5 sm:grid-cols-2">
        {num("buffer_minutes", "Gap after each consultation (minutes)", "Rest time between patients")}
        {num("min_notice_hours", "Earliest booking (hours ahead)", "Stops last-minute bookings")}
        {num("max_advance_days", "Furthest booking (days ahead)", "How far into the future")}
        {num("hold_minutes", "Hold a slot while a patient pays (minutes)", "Card or online payment")}
      </div>
      <Field label="Fallback video link (optional)" htmlFor="r-meet" hint="Only used if Google Calendar cannot create a fresh Meet link. Leave empty once Google is connected.">
        <Input id="r-meet" inputMode="url" value={v.default_meet_url} onChange={(e) => setV({ ...v, default_meet_url: e.target.value })} placeholder="https://meet.google.com/abc-defg-hij" />
      </Field>
      <Field label="Message for phone and WhatsApp calls" htmlFor="r-phone" hint="Shown to the patient, for example which number you will call from.">
        <Textarea id="r-phone" rows={3} value={v.phone_instructions} onChange={(e) => setV({ ...v, phone_instructions: e.target.value })} />
      </Field>
      <div><SaveButton pending={pending} /></div>
    </form>
  );
}

/** Google Calendar connection: connect, status, and disconnect. All logic
 * runs through server actions — this card is UI text plus buttons. */
export function GoogleCalendarCard() {
  const { pending, run } = useSave();
  const [status, setStatus] = useState<{ connected: boolean; email: string | null; calendarId: string | null } | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    getGoogleStatusAction().then((s) => {
      if (live) {
        setStatus(s);
        setLoaded(true);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  return (
    <section className="grid max-w-3xl gap-4 rounded-2xl border bg-card p-6">
      <div>
        <h3 className="font-display text-xl font-semibold">Google Calendar</h3>
        <p className="text-sm text-muted-foreground">
          Every confirmed booking gets a calendar event: video calls get their own Google Meet link, phone and
          WhatsApp calls carry the call details on the event. Connecting replaces the permanent Meet link above for
          new bookings. Disconnecting keeps old events and links — only new bookings stop syncing.
        </p>
      </div>
      {!loaded ? (
        <p className="text-sm text-muted-foreground">Checking connection…</p>
      ) : status?.connected ? (
        <div className="grid gap-3">
          <p className="text-sm">
            Connected as <strong>{status.email ?? "your Google account"}</strong>
            {status.calendarId ? ` · calendar “${status.calendarId}”` : ""}.
          </p>
          <div>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => run(async () => {
                const r = await disconnectGoogleAction();
                if (r.ok) setStatus(await getGoogleStatusAction());
                return r;
              })}
            >
              {pending ? <Loader2 className="animate-spin" /> : null} Disconnect Google
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">
            Not connected. Save your Google client ID and secret under Google (Calendar + Meet) below, then connect.
          </p>
          <div>
            <Button type="button" asChild>
              <a href="/api/auth/google">Connect Google Calendar</a>
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

export function SecretField({ k, status, onChanged }: { k: SecretKey; status: { saved: boolean; hint: string | null }; onChanged: () => void }) {
  const meta = SECRET_KEYS[k];
  const [val, setVal] = useState("");
  const { pending, run } = useSave();
  const secretish = !/email_from|phone_id|template|client_id/.test(k);
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`k-${k}`}>{meta.label}</Label>
        {status.saved && <Badge variant="success"><Check className="size-3" /> Saved{status.hint ? ` ${status.hint}` : ""}</Badge>}
      </div>
      <div className="flex gap-2">
        <Input
          id={`k-${k}`}
          type={secretish ? "password" : "text"}
          autoComplete="off"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={status.saved ? "Enter a new value to replace it" : meta.placeholder}
        />
        <Button
          type="button"
          variant="outline"
          disabled={pending || !val.trim()}
          onClick={() => run(async () => {
            const r = await saveSecrets({ [k]: val });
            if (r.ok) {
              setVal("");
              onChanged();
            }
            return r;
          })}
        >
          Save
        </Button>
        {status.saved && (
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${meta.label}`} disabled={pending} onClick={() => run(async () => {
            const r = await removeSecret(k);
            if (r.ok) onChanged();
            return r;
          })}>
            <Trash2 />
          </Button>
        )}
      </div>
    </div>
  );
}

type PayToggleKey = Exclude<keyof PrivateSettings["payments"], "display_mode">;
type DisplayMode = PrivateSettings["payments"]["display_mode"];

const DISPLAY_MODES: { id: DisplayMode; label: string; hint: string }[] = [
  { id: "both", label: "Both gateways", hint: "Patients choose Paystack or Flutterwave." },
  { id: "paystack_only", label: "Paystack only", hint: "Only Paystack is offered at checkout." },
  { id: "flutterwave_only", label: "Flutterwave only", hint: "Only Flutterwave is offered at checkout." },
];

export function PaymentsForm({
  priv,
  secrets,
  webhookBase,
  refresh,
}: {
  priv: PrivateSettings;
  secrets: Record<SecretKey, { saved: boolean; hint: string | null }>;
  webhookBase: string;
  refresh: () => void;
}) {
  const { pending, run } = useSave();
  const [pay, setPay] = useState({ ...priv.payments, display_mode: priv.payments.display_mode ?? ("both" as DisplayMode) });
  const [bank, setBank] = useState({ bank_name: "", account_name: "", account_number: "", note: "", ...priv.bank_details });
  // Task 2 removed bank transfer: paid bookings are gateway-only. The bank
  // account fields below stay so existing details are kept in storage, but
  // there is no on/off toggle card for transfer anymore.
  const card = (id: PayToggleKey, title: string, blurb: string, children?: React.ReactNode) => (
    <section className="grid gap-4 rounded-2xl border bg-card p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="font-display text-xl font-semibold">{title}</h3>
          <p className="text-sm text-muted-foreground">{blurb}</p>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor={`pay-${id}`} className="text-sm font-normal">{pay[id] ? "On" : "Off"}</Label>
          <Switch id={`pay-${id}`} checked={pay[id]} onCheckedChange={(v) => setPay({ ...pay, [id]: v })} />
        </div>
      </div>
      {children}
    </section>
  );
  return (
    <div className="grid max-w-3xl gap-6">
      {card("paystack", "Paystack", "Cards, bank and USSD. Best for patients in Nigeria.", (
        <>
          <SecretField k="paystack_secret" status={secrets.paystack_secret} onChanged={refresh} />
          <p className="text-sm text-muted-foreground">
            In Paystack, set the webhook URL to <code className="rounded bg-mint-100 px-1.5 py-0.5">{webhookBase}/api/webhooks/paystack</code>. USD must be enabled on your Paystack dashboard for dollar charges — confirm before going live.
          </p>
        </>
      ))}
      {card("flutterwave", "Flutterwave", "Cards and bank payments in naira or dollars.", (
        <>
          <SecretField k="flutterwave_secret" status={secrets.flutterwave_secret} onChanged={refresh} />
          <SecretField k="flutterwave_webhook_hash" status={secrets.flutterwave_webhook_hash} onChanged={refresh} />
          <p className="text-sm text-muted-foreground">
            In Flutterwave, set the webhook URL to <code className="rounded bg-mint-100 px-1.5 py-0.5">{webhookBase}/api/webhooks/flutterwave</code> and use the same secret hash as above. USD must be enabled on your Flutterwave dashboard for dollar charges — confirm before going live.
          </p>
        </>
      ))}
      <fieldset className="grid gap-3 rounded-2xl border bg-card p-6">
        <legend className="font-display text-xl font-semibold">Which gateways patients see</legend>
        <p className="-mt-1 text-sm text-muted-foreground">Only gateways you switch on above are offered, narrowed by this choice.</p>
        {DISPLAY_MODES.map((m) => (
          <div key={m.id} className="flex items-start gap-2.5">
            <input
              id={`display-${m.id}`}
              type="radio"
              name="gateway-display-mode"
              className="mt-1 size-4 accent-pine-900"
              checked={pay.display_mode === m.id}
              onChange={() => setPay({ ...pay, display_mode: m.id })}
            />
            <div>
              <Label htmlFor={`display-${m.id}`}>{m.label}</Label>
              <p className="text-sm text-muted-foreground">{m.hint}</p>
            </div>
          </div>
        ))}
      </fieldset>
      <section className="grid gap-4 rounded-2xl border bg-card p-6">
        <div>
          <h3 className="font-display text-xl font-semibold">Bank details on file</h3>
          <p className="text-sm text-muted-foreground">Kept for your records. Patients can no longer pay by transfer — paid bookings go through a gateway.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bank" htmlFor="b-bank"><Input id="b-bank" value={bank.bank_name} onChange={(e) => setBank({ ...bank, bank_name: e.target.value })} /></Field>
          <Field label="Account name" htmlFor="b-name"><Input id="b-name" value={bank.account_name} onChange={(e) => setBank({ ...bank, account_name: e.target.value })} /></Field>
          <Field label="Account number" htmlFor="b-num"><Input id="b-num" inputMode="numeric" value={bank.account_number} onChange={(e) => setBank({ ...bank, account_number: e.target.value })} /></Field>
          <Field label="Note to patients" htmlFor="b-note"><Input id="b-note" value={bank.note} onChange={(e) => setBank({ ...bank, note: e.target.value })} /></Field>
        </div>
      </section>
      <div>
        <Button disabled={pending} onClick={() => run(() => savePayments({ payments: pay, bank_details: bank }))}>
          {pending ? <Loader2 className="animate-spin" /> : null} Save payment settings
        </Button>
      </div>
    </div>
  );
}

export function NotificationsForm({
  priv,
  secrets,
  refresh,
}: {
  priv: PrivateSettings;
  secrets: Record<SecretKey, { saved: boolean; hint: string | null }>;
  refresh: () => void;
}) {
  const { pending, run } = useSave();
  const [email, setEmail] = useState(priv.notify.email);
  const [wa, setWa] = useState(priv.notify.whatsapp);
  return (
    <div className="grid max-w-3xl gap-6">
      <section className="grid gap-5 rounded-2xl border bg-card p-6">
        <h3 className="font-display text-xl font-semibold">Reminders</h3>
        <div className="flex items-center gap-3"><Switch id="n-email" checked={email} onCheckedChange={setEmail} /><Label htmlFor="n-email">Send email confirmations and reminders</Label></div>
        <div className="flex items-center gap-3"><Switch id="n-wa" checked={wa} onCheckedChange={setWa} /><Label htmlFor="n-wa">Send WhatsApp confirmations and reminders</Label></div>
        <p className="text-sm text-muted-foreground">Reminders go out automatically 24 hours, 1 hour, and 2 minutes before each consultation.</p>
        <div>
          <Button
            disabled={pending}
            onClick={() =>
              run(() =>
                saveNotifications({
                  email,
                  whatsapp: wa,
                }),
              )
            }
          >
            Save reminders
          </Button>
        </div>
      </section>
      <section className="grid gap-5 rounded-2xl border bg-card p-6">
        <h3 className="font-display text-xl font-semibold">Email (Resend)</h3>
        <SecretField k="resend_api_key" status={secrets.resend_api_key} onChanged={refresh} />
        <SecretField k="email_from" status={secrets.email_from} onChanged={refresh} />
      </section>
      <section className="grid gap-5 rounded-2xl border bg-card p-6">
        <h3 className="font-display text-xl font-semibold">WhatsApp (Cloud API)</h3>
        <SecretField k="whatsapp_token" status={secrets.whatsapp_token} onChanged={refresh} />
        <SecretField k="whatsapp_phone_id" status={secrets.whatsapp_phone_id} onChanged={refresh} />
        <SecretField k="whatsapp_template" status={secrets.whatsapp_template} onChanged={refresh} />
        <p className="text-sm text-muted-foreground">WhatsApp only lets businesses start a conversation with an approved message template. Create one in Meta Business Manager with one text variable, and enter its name above.</p>
      </section>
      <section className="grid gap-5 rounded-2xl border bg-card p-6">
        <h3 className="font-display text-xl font-semibold">Google (Calendar + Meet)</h3>
        <SecretField k="google_client_id" status={secrets.google_client_id} onChanged={refresh} />
        <SecretField k="google_client_secret" status={secrets.google_client_secret} onChanged={refresh} />
        <p className="text-sm text-muted-foreground">
          Create an OAuth client in Google Cloud Console (web application), add{" "}
          <code className="rounded bg-mint-100 px-1.5 py-0.5">/api/auth/google/callback</code> as a redirect URI,
          and paste the client ID and secret here. Only calendar event access is requested — never mail.
        </p>
      </section>
    </div>
  );
}
