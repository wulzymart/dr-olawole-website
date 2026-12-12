import type { Metadata } from "next";
import { getSite } from "@/lib/data";
import { websiteMetadata } from "@/lib/site-metadata";
import { SpeakingEnquiryForm } from "@/components/site/speaking-enquiry-form";

const DEFAULT_INTRO =
  "I speak on family medicine, preventive care and plain-language health, and I am happy to tailor a session for your team, school or community group.";

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSite();
  return websiteMetadata(
    site,
    "/speaking",
    "Speaking",
    `Invite ${site.doctor_name} to speak on family medicine, prevention and making health information easier to understand.`,
  );
}

export default async function SpeakingPage() {
  const site = await getSite();
  const speaking = site.speaking;
  const hasCopy = speaking.topics.length > 0 || speaking.formats.length > 0 || speaking.past.length > 0;
  const enquiryEmail = speaking.enquiry_email || site.contact_email || "";

  return (
    <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8 lg:py-20">
      <h1 className="display-1 max-w-3xl !text-[clamp(2.6rem,1.6rem+4.4vw,5rem)]">Speaking</h1>
      {!hasCopy && <p className="lede mt-6 measure">{DEFAULT_INTRO}</p>}

      {speaking.topics.length > 0 && (
        <section aria-labelledby="speaking-topics" className="mt-16">
          <h2 id="speaking-topics" className="display-3">Topics</h2>
          <dl className="mt-8 grid gap-x-12 gap-y-10 border-t border-border pt-8 md:grid-cols-2">
            {speaking.topics.map((topic) => (
              <div key={topic.title}>
                <dt className="font-display text-xl font-semibold">{topic.title}</dt>
                {topic.detail && <dd className="mt-1.5 text-muted-foreground">{topic.detail}</dd>}
              </div>
            ))}
          </dl>
        </section>
      )}

      {speaking.formats.length > 0 && (
        <section aria-labelledby="speaking-formats" className="mt-16">
          <h2 id="speaking-formats" className="display-3">Formats</h2>
          <ul className="mt-8 flex flex-wrap gap-3">
            {speaking.formats.map((format) => (
              <li key={format} className="rounded-full border border-border bg-white px-5 py-2 font-medium">{format}</li>
            ))}
          </ul>
        </section>
      )}

      {speaking.past.length > 0 && (
        <section aria-labelledby="speaking-past" className="mt-16">
          <h2 id="speaking-past" className="display-3">Past engagements</h2>
          <ul className="mt-8 grid gap-4 border-t border-border pt-8 sm:grid-cols-2">
            {speaking.past.map((engagement) => (
              <li key={engagement} className="rounded-2xl border border-border bg-white p-5 font-medium">{engagement}</li>
            ))}
          </ul>
        </section>
      )}

      {speaking.media_kit_url && (
        <p className="mt-12">
          <a className="font-semibold underline" href={speaking.media_kit_url} rel="noopener noreferrer" target="_blank">
            Media kit and speaker bio
          </a>
        </p>
      )}

      <section id="enquiry" aria-labelledby="speaking-enquiry" className="mt-20 rounded-3xl bg-mint-100 p-8 sm:p-12">
        <h2 id="speaking-enquiry" className="display-3 max-w-xl">Invite me to speak</h2>
        <p className="lede mt-4 measure">
          Tell me about your event, your audience and what you would like covered. I read every enquiry myself.
        </p>
        <div className="mt-8 max-w-3xl bg-white p-6 sm:p-8">
          <SpeakingEnquiryForm email={enquiryEmail} />
        </div>
      </section>
    </div>
  );
}
