import type { Metadata } from "next";
import type { Post, SiteSettings } from "./types";
import { coverImageUrl, isArticleImageUrl } from "./article-urls";
import { siteUrl } from "./site-url";

export const INDEXABLE_SITE_PATHS = ["/", "/about", "/book", "/articles", "/watch", "/speaking"] as const;

export function absoluteSiteUrl(path: string): string {
  return new URL(path, siteUrl()).href;
}

export function articlePath(slug: string): string {
  return `/articles/${encodeURIComponent(slug)}`;
}

export function siteImageUrl(site: SiteSettings): string {
  const photo = site.photo_url;
  return absoluteSiteUrl(photo && isArticleImageUrl(photo) ? photo : "/images/doctor.jpg");
}

export function websiteMetadata(site: SiteSettings, path: string, title: string, description: string): Metadata {
  const url = absoluteSiteUrl(path);
  const images = [{ url: siteImageUrl(site), alt: site.doctor_name }];
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", url, title, description, siteName: site.doctor_name, locale: "en_NG", images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

export function publishedArticleMetadata(site: SiteSettings, post: Post): Metadata {
  const title = post.seo_title || post.title;
  const description = post.seo_description || post.excerpt || site.seo_description || site.tagline;
  const socialTitle = post.og_title || title;
  const socialDescription = post.og_description || description;
  const url = absoluteSiteUrl(articlePath(post.slug));
  const cover = coverImageUrl(post);
  const override = post.og_image_url && isArticleImageUrl(post.og_image_url) ? post.og_image_url : null;
  const socialImage = override ?? cover;
  const images = [{
    url: socialImage ? absoluteSiteUrl(socialImage) : siteImageUrl(site),
    alt: override ? undefined : cover ? post.cover_alt || undefined : site.doctor_name,
  }];
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      url,
      siteName: site.doctor_name,
      locale: "en_NG",
      title: socialTitle,
      description: socialDescription,
      publishedTime: post.published_at ?? undefined,
      modifiedTime: post.updated_at,
      authors: [absoluteSiteUrl("/about")],
      section: post.category ?? undefined,
      tags: post.tags,
      images,
    },
    twitter: { card: "summary_large_image", title: socialTitle, description: socialDescription, images },
  };
}

export function serializeJsonLd(value: object): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
