import type { Metadata } from "next";
import Link from "next/link";
import { getSite } from "@/lib/data";
import { websiteMetadata } from "@/lib/site-metadata";

const UPDATED = "9 December 2026";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  return websiteMetadata(site, "/terms", "Terms of use",
    `The terms that apply when you use ${site.doctor_name}'s website or book an online consultation.`);
}

export default async function TermsPage() {
  const site = await getSite();
  const contact = site.contact_email
    ? <a className="underline" href={`mailto:${site.contact_email}`}>{site.contact_email}</a>
    : <>the contact shown on your booking confirmation</>;
  return (
    <article className="mx-auto max-w-3xl px-5 py-14 sm:px-8 lg:py-20">
      <h1 className="display-2">Terms of use</h1>
      <p className="mt-4 text-muted-foreground">Last updated: {UPDATED}</p>
      <div className="mt-10 grid gap-10 text-[1.02rem] leading-relaxed">
        <p>
          These terms apply when you use this website and when you book a consultation with {site.doctor_name} ({site.post_nominals}).
          By booking or using the site you accept them. If you do not accept them, please do not book.
        </p>

        <Section title="What this service is">
          <p>
            This is an online consultation service for non-emergency advice, offered by video (Google Meet), phone or
            WhatsApp. It is not a hospital, emergency service or substitute for in-person examination. If you think
            you are having a medical emergency, go to the nearest hospital or call your local emergency number
            instead of booking.
          </p>
        </Section>

        <Section title="Booking and payment">
          <ul className="grid list-disc gap-2 pl-5">
            <li>Prices are shown before you pay, in the currency displayed at checkout. The amount charged is the amount shown for the consultation you choose.</li>
            <li>Payments are processed by Paystack or Flutterwave depending on the method offered. Your chosen time is held for a short period while you pay; if payment is not completed, the hold expires and the time is released.</li>
            <li>Your booking is confirmed only after the payment provider confirms the payment (consultations that are free need no payment).</li>
            <li>You are responsible for the accuracy of the details you enter, especially your email, phone and WhatsApp numbers. Confirmations and join links go to those details.</li>
          </ul>
        </Section>

        <Section title="Moving or cancelling">
          <ul className="grid list-disc gap-2 pl-5">
            <li>You can reschedule a confirmed appointment up to 5 hours before it starts, from your account or the link in your confirmation email.</li>
            <li>You can cancel before the start time. Cancelling more than 24 hours before gives a full refund; inside 24 hours, an 80% refund applies (a 20% fee). Free consultations have nothing to refund.</li>
            <li>If the appointment is cancelled by the doctor, you are refunded in full.</li>
            <li>Refunds go back to the original payment method and can take a few business days depending on the provider.</li>
            <li>Please arrive on time and be reachable at the number you gave. If you do not attend, the consultation may be recorded as a no-show and no refund is due.</li>
          </ul>
        </Section>

        <Section title="Limits of online consultation">
          <p>
            A doctor cannot examine you physically over video or phone, and some problems need in-person assessment.
            The doctor may advise you to seek in-person or emergency care. Online consultation may also not be
            suitable for very young children, or for urgent or life-threatening symptoms.
          </p>
          <p>
            Prescriptions and referral letters, where given, are at the doctor&apos;s professional discretion and
            subject to the law of the country where you are located. Not every medicine can be prescribed remotely.
          </p>
        </Section>

        <Section title="Your account">
          <p>
            You must be at least 18 to create an account; a parent or guardian must book for anyone younger. Keep
            your password private and tell us promptly if you believe someone else can access your account. You are
            responsible for activity under your account.
          </p>
        </Section>

        <Section title="Acceptable use">
          <p>
            Do not use this site to impersonate someone else, to submit false information for a booking, to send
            abusive or threatening messages, or to interfere with the service. We may cancel a booking or an
            account that is used this way.
          </p>
        </Section>

        <Section title="Liability">
          <p>
            The doctor is a licensed medical professional and medical care is provided with professional skill and
            care. To the extent the law allows, {site.doctor_name} is not liable for loss caused by relying on general
            educational content on this website, by delays caused by your devices, internet connection or third-party
            services, or by information you entered incorrectly. Nothing in these terms limits liability that the law
            does not allow to be limited.
          </p>
        </Section>

        <Section title="Governing law">
          <p>
            These terms are governed by the laws of the Federal Republic of Nigeria, and disputes are subject to the
            courts of Nigeria, unless your local consumer law gives you stronger rights.
          </p>
        </Section>

        <Section title="Changes">
          <p>
            These terms may be updated from time to time; the current version is always on this page with its date.
            The terms that applied when you booked govern that booking.
          </p>
        </Section>

        <Section title="Contact">
          <p>Questions about these terms: {contact}.</p>
        </Section>

        <p className="text-muted-foreground">
          See also the <Link className="underline" href="/privacy">privacy policy</Link>.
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
