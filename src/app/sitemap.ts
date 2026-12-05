import type { MetadataRoute } from "next";
import { getPublishedArticlePaths } from "@/lib/data";
import { absoluteSiteUrl, articlePath, INDEXABLE_SITE_PATHS } from "@/lib/site-metadata";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const posts = await getPublishedArticlePaths();
  return [
    ...INDEXABLE_SITE_PATHS.map((path) => ({ url: absoluteSiteUrl(path) })),
    ...posts.map(({ slug, updatedAt }) => ({ url: absoluteSiteUrl(articlePath(slug)), lastModified: updatedAt })),
  ];
}
