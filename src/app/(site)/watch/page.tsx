import type { Metadata } from "next";
import { getSite, getVideos } from "@/lib/data";
import { serializeJsonLd, websiteMetadata } from "@/lib/site-metadata";
import { CONTENT_PILLARS, videoJsonLd } from "@/lib/videos";
import { VideoCard } from "@/components/site/video-card";
import type { ContentPillar, Video } from "@/lib/types";

const PILLAR_LABEL: Record<ContentPillar, string> = {
  everyday: "Everyday health",
  condition: "Conditions",
  family: "Family and children",
  navigation: "Navigating care",
  profession: "Life as a doctor",
};

export async function generateMetadata(): Promise<Metadata> {
  return websiteMetadata(
    await getSite(),
    "/watch",
    "Watch",
    "Short videos on everyday health, long-term conditions and finding your way through care, in plain language.",
  );
}

export default async function WatchPage() {
  const videos = await getVideos();
  const groups: { key: string; label: string; items: Video[] }[] = CONTENT_PILLARS
    .map((pillar) => ({ key: pillar, label: PILLAR_LABEL[pillar], items: videos.filter((v) => v.pillar === pillar) }))
    .filter((group) => group.items.length > 0);
  const ungrouped = videos.filter((v) => !v.pillar);
  if (ungrouped.length > 0) groups.push({ key: "more", label: "More videos", items: ungrouped });

  return (
    <div className="mx-auto max-w-7xl px-5 py-14 sm:px-8 lg:py-20">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(videoJsonLd(videos)) }} />
      <h1 className="display-1 max-w-3xl !text-[clamp(2.6rem,1.6rem+4.4vw,5rem)]">Watch and learn</h1>
      <p className="lede mt-6 measure">
        Short talks, reels and interviews on the questions people bring to the clinic most often.
      </p>

      {videos.length === 0 ? (
        <p className="mt-16 rounded-2xl border border-dashed border-border p-10 text-center text-muted-foreground">
          Videos are on the way. Please check back soon.
        </p>
      ) : (
        <div className="mt-16 space-y-20">
          {groups.map((group) => (
            <section key={group.key} aria-labelledby={`pillar-${group.key}`}>
              <h2 id={`pillar-${group.key}`} className="display-3">{group.label}</h2>
              <div className="mt-8 grid gap-x-8 gap-y-12 border-t border-border pt-8 md:grid-cols-2 lg:grid-cols-3">
                {group.items.map((video) => <VideoCard key={video.id} video={video} />)}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Newsletter signup is added with the newsletter in a later task. */}
      <section id="newsletter" aria-labelledby="newsletter-title" className="mt-24 rounded-3xl bg-mint-100 p-8 sm:p-12">
        <h2 id="newsletter-title" className="display-3 max-w-xl">New videos and articles, by email</h2>
        <p className="lede mt-4 measure">A short note when something worth watching or reading is published.</p>
        <p className="mt-6 text-sm font-semibold text-pine-800">The sign-up form is coming soon.</p>
      </section>
    </div>
  );
}
