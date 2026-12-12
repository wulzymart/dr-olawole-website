import type { Metadata } from "next";
import Link from "next/link";
import { getSite } from "@/lib/data";
import { websiteMetadata } from "@/lib/site-metadata";

const UPDATED = "9 December 2026";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  return websiteMetadata(site, "/privacy", "Privacy policy",
    `How ${site.doctor_name} collects, uses and protects your personal and health information.`);
}

export default async function PrivacyPage() {
  const site = await getSite();
  const contact = site.contact_email
    ? <>email <a className="underline" href={`mailto:${site.contact_email}`}>{site.contact_email}</a></>
    : <>reply to the confirmation email you received for your booking</>;
  return (
    <article className="mx-auto max-w-3xl px-5 py-14 sm:px-8 lg:py-20">
      <h1 className="display-2">Privacy policy</h1>
      <p className="mt-4 text-muted-foreground">Last updated: {UPDATED}</p>
      <div className="mt-10 grid gap-10 text-[1.02rem] leading-relaxed">
        <p>
          This policy explains how {site.doctor_name} ({site.post_nominals}) handles your information when you use
          this website, book a consultation, or create an account. It covers the personal and health information
          you give us and the records produced during your care.
        </p>

        <Section title="What we collect">
          <ul className="grid list-disc gap-2 pl-5">
            <li><strong>Booking details:</strong> your name, email, phone number, optional WhatsApp number, age, gender, home address, the reason you give for the visit, your time zone, and the consultation type, meeting mode and time you choose.</li>
            <li><strong>Account details:</strong> your name, email and password. Passwords are stored only as salted hashes; we never see them.</li>
            <li><strong>Payment information:</strong> the amount, currency, status and provider reference for each payment. Card and bank details are entered on the payment provider&apos;s checkout page and are never sent to or stored on this website.</li>
            <li><strong>Care records:</strong> the notes written during your consultation and the summary shared with you afterwards, if any. These are encrypted at rest.</li>
            <li><strong>Technical data:</strong> the session cookies that keep you signed in, and your approximate country used to show prices in a suitable currency.</li>
          </ul>
        </Section>

        <Section title="Why we use it">
          <ul className="grid list-disc gap-2 pl-5">
            <li>To provide the consultation you booked, including video, phone or WhatsApp contact.</li>
            <li>To take payment, issue refunds, and keep financial records.</li>
            <li>To send confirmations, reminders, calendar invites and follow-up summaries.</li>
            <li>To keep the medical records a doctor is expected to keep.</li>
            <li>To keep your account and the service secure.</li>
          </ul>
        </Section>

        <Section title="Who we share it with">
          <p>
            We do not sell your information. We share only what is needed with the providers that make the service
            work: payment processors (Paystack and Flutterwave) for payments and refunds, email and messaging
            providers for confirmations and reminders, and Google Calendar / Google Meet when your consultation is
            a video call. Your consultation notes are visible only to {site.doctor_name}. We may also disclose
            information where the law requires it.
          </p>
        </Section>

        <Section title="How long we keep it">
          <p>
            Medical and financial records are kept for as long as your care and legal record-keeping obligations
            require. Account details are kept while your account exists. You can ask us to delete information that
            we are not required to keep, and we will do so where the law allows.
          </p>
        </Section>

        <Section title="Security">
          <p>
            Consultation records are encrypted at rest, access to the dashboard is restricted to the doctor, and
            passwords are hashed. No online service can promise perfect security, but we work to protect your
            information and to limit who can see it.
          </p>
        </Section>

        <Section title="Your choices and rights">
          <p>
            You can ask for a copy of your information, ask us to correct it, or ask us to delete it: {contact}. You
            can also choose not to provide optional details such as a WhatsApp number or the reason for your visit,
            though some information is needed to provide care.
          </p>
        </Section>

        <Section title="Children">
          <p>
            Consultations for anyone under 18 should be booked by a parent or guardian, who is responsible for the
            information shared.
          </p>
        </Section>

        <Section title="Emergencies">
          <p>
            This service is for non-emergency advice. If you think you are having a medical emergency, go to the
            nearest hospital or call your local emergency number.
          </p>
        </Section>

        <Section title="Changes">
          <p>
            If this policy changes, the updated version will appear on this page with a new date. Significant
            changes will be communicated where we can.
          </p>
        </Section>

        <p className="text-muted-foreground">
          See also the <Link className="underline" href="/terms">terms of use</Link>.
        </p>
      </div>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="font-display text-2xl font-semibold">{title}</h2>
      <div className="mt-3 grid gap-3">{children}</div>
    </section>
  );
}
