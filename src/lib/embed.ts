import { isHttpsUrl, isLocalAssetUrl } from "./article-urls";

const YOUTUBE_FRAME = /^https:\/\/(www\.)?(youtube-nocookie\.com|youtube\.com)\/embed\/[\w-]{6,}(\?[\w=&%.-]*)?$/;
const VIMEO_FRAME = /^https:\/\/player\.vimeo\.com\/video\/\d+(\?[\w=&%.-]*)?$/;
const YOUTUBE_ID = /^[\w-]{6,}$/;

export function isEmbedFrame(src: string): boolean {
  return YOUTUBE_FRAME.test(src) || VIMEO_FRAME.test(src);
}

export function isEmbedVideo(src: string): boolean {
  return isHttpsUrl(src) || isLocalAssetUrl(src);
}

/** Turns a pasted video link into an allowlisted iframe or a direct video URL. */
export function toEmbedUrl(input: string): { kind: "iframe" | "video"; src: string } | null {
  const raw = input.trim();
  if (!isHttpsUrl(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "");

  if (host === "youtu.be" || host === "youtube.com" || host === "youtube-nocookie.com") {
    const id = host === "youtu.be"
      ? url.pathname.split("/")[1]
      : url.searchParams.get("v") ?? url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)\/?$/)?.[1];
    if (!id || !YOUTUBE_ID.test(id)) return null;
    const time = url.searchParams.get("t") || url.searchParams.get("start");
    const start = time && /^\d{1,10}s?$/.test(time) ? `?start=${parseInt(time, 10)}` : "";
    return { kind: "iframe", src: `https://www.youtube-nocookie.com/embed/${id}${start}` };
  }
  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const id = url.pathname.match(/(\d{6,})/)?.[1];
    return id ? { kind: "iframe", src: `https://player.vimeo.com/video/${id}` } : null;
  }
  if (/\.(mp4|webm)$/i.test(url.pathname)) return { kind: "video", src: url.toString() };
  return null;
}
