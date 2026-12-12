import "server-only";
import { cache } from "react";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { getDb } from "./db";
import { posts, services, siteSettings, videos, faqs, testimonials } from "./db/schema";
import type { Faq, Post, Service, SiteSettings, Testimonial, Video } from "./types";

export const DEFAULT_SITE: SiteSettings = {
  doctor_name: "Dr Olawole Olawale Martins",
  short_name: "Dr Olawole",
  post_nominals: "MBBS",
  specialty: "Resident Doctor in Family Medicine",
  headline: "Know the facts. Live healthier.",
  tagline: "Clear, evidence-based guidance on prevention, long-term conditions and everyday health, in plain language.",
  short_bio: "",
  about_html: "",
  credentials: [],
  experience: [],
  education: [],
  interests: [],
  approach: [],
  engagements: [],
  mdcn_number: null,
  photo_url: null,
  contact_email: null,
  phone: null,
  whatsapp_number: null,
  location: null,
  socials: {},
  seo_description: null,
  timezone: "Africa/Lagos",
  speaking: { topics: [], formats: [], past: [], media_kit_url: null, enquiry_email: null },
};

export const getSite = cache(async (): Promise<SiteSettings> => {
  try {
    const [data] = await getDb().select().from(siteSettings).where(eq(siteSettings.id, 1));
    return { ...DEFAULT_SITE, ...data };
  } catch {
    return DEFAULT_SITE;
  }
});

export async function getServices(): Promise<Service[]> {
  try {
    return await getDb().select().from(services)
      .where(eq(services.is_active, true))
      .orderBy(services.sort_order, services.duration_minutes);
  } catch {
    return [];
  }
}

const postList = {
  id: posts.id, slug: posts.slug, title: posts.title, excerpt: posts.excerpt, cover_url: posts.cover_url,
  cover_media_id: posts.cover_media_id, cover_alt: posts.cover_alt, published_at: posts.published_at, category: posts.category, tags: posts.tags,
  reading_minutes: posts.reading_minutes, status: posts.status, seo_title: posts.seo_title,
  seo_description: posts.seo_description, og_title: posts.og_title, og_description: posts.og_description,
  og_image_url: posts.og_image_url, created_at: posts.created_at, updated_at: posts.updated_at,
};

function publishedPosts() {
  return and(eq(posts.status, "published"), lte(posts.published_at, sql`now()`));
}

export async function getPosts(opts: { limit?: number; category?: string } = {}): Promise<Omit<Post, "content_html" | "content_json">[]> {
  try {
    const query = getDb().select(postList).from(posts)
      .where(and(publishedPosts(), opts.category ? eq(posts.category, opts.category) : undefined))
      .orderBy(desc(posts.published_at));
    return await (opts.limit ? query.limit(opts.limit) : query);
  } catch {
    return [];
  }
}

export const getPost = cache(async (slug: string): Promise<Post | null> => {
  try {
    const [post] = await getDb().select().from(posts)
      .where(and(eq(posts.slug, slug), publishedPosts()));
    return post ?? null;
  } catch {
    return null;
  }
});

export async function getCategories() {
  const posts = await getPosts();
  const counts = new Map<string, number>();
  for (const p of posts) if (p.category) counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
}

export async function getVideos(opts: { limit?: number; featured?: boolean } = {}): Promise<Video[]> {
  try {
    const query = getDb().select().from(videos)
      .where(and(eq(videos.is_active, true), opts.featured ? eq(videos.is_featured, true) : undefined))
      .orderBy(videos.sort_order, desc(videos.published_at));
    return await (opts.limit ? query.limit(opts.limit) : query);
  } catch {
    return [];
  }
}

export async function getFaqs(): Promise<Faq[]> {
  try {
    return await getDb().select().from(faqs)
      .where(eq(faqs.is_active, true))
      .orderBy(faqs.sort_order);
  } catch {
    return [];
  }
}

export async function getTestimonials(): Promise<Testimonial[]> {
  try {
    return await getDb().select().from(testimonials)
      .where(and(eq(testimonials.is_active, true), eq(testimonials.consent_confirmed, true)))
      .orderBy(desc(testimonials.is_featured), testimonials.sort_order, testimonials.created_at);
  } catch {
    return [];
  }
}

export async function getPublishedArticlePaths() {
  return getDb().select({ slug: posts.slug, updatedAt: posts.updated_at }).from(posts)
    .where(publishedPosts()).orderBy(desc(posts.published_at));
}
