import { ArrowUpRight, Play } from "lucide-react";
import { embedFor } from "@/lib/videos";
import type { Video, VideoPlatform } from "@/lib/types";

const PLATFORM_LABEL: Record<VideoPlatform, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  x: "X",
  threads: "Threads",
  facebook: "Facebook",
  other: "Video",
};

export function VideoCard({ video }: { video: Video }) {
  const embed = embedFor(video.platform, video.url);
  return (
    <article className="flex flex-col">
      {embed.kind === "iframe" ? (
        <div className="aspect-video overflow-hidden rounded-2xl bg-pine-900">
          <iframe
            src={embed.src}
            title={video.title}
            loading="lazy"
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            className="size-full"
          />
        </div>
      ) : (
        <a
          href={video.url}
          target="_blank"
          rel="noopener noreferrer"
          className="group relative flex aspect-video flex-col justify-between overflow-hidden rounded-2xl bg-pine-900 p-5 text-cream"
        >
          {video.thumbnail_url && (
            <span
              aria-hidden
              className="absolute inset-0 bg-cover bg-center opacity-40 transition-opacity group-hover:opacity-50"
              style={{ backgroundImage: `url(${JSON.stringify(video.thumbnail_url)})` }}
            />
          )}
          <span className="relative inline-flex items-center gap-2 text-sm font-semibold text-mint-200">
            <Play className="size-4" /> {PLATFORM_LABEL[video.platform]}
          </span>
          <span className="relative inline-flex items-center gap-1.5 font-display text-xl font-semibold">
            Watch on {PLATFORM_LABEL[video.platform]} <ArrowUpRight className="size-5" />
          </span>
        </a>
      )}
      <h3 className="mt-4 font-display text-xl font-semibold leading-snug">{video.title}</h3>
      {video.description && <p className="mt-1.5 line-clamp-3 text-muted-foreground">{video.description}</p>}
    </article>
  );
}
