import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Article } from "@/components/site/article";
import { coverImageUrl } from "@/lib/article-urls";
import { getPost, getPosts, getSite } from "@/lib/data";
import { absoluteSiteUrl, articlePath, publishedArticleMetadata, serializeJsonLd } from "@/lib/site-metadata";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const [post, site] = await Promise.all([getPost(slug), getSite()]);
  if (!post) notFound();
  return publishedArticleMetadata(site, post);
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params;
  const [post, site] = await Promise.all([getPost(slug), getSite()]);
  if (!post) notFound();
  const more = (await getPosts({ limit: 4 })).filter((p) => p.slug !== post.slug).slice(0, 3);
  const url = absoluteSiteUrl(articlePath(post.slug));
  const cover = coverImageUrl(post);
  const author = { "@type": "Physician", name: site.doctor_name, url: absoluteSiteUrl("/about") };
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "MedicalWebPage",
    url,
    headline: post.title,
    description: post.excerpt,
    datePublished: post.published_at,
    dateModified: post.updated_at,
    image: cover ? absoluteSiteUrl(cover) : undefined,
    author,
    reviewedBy: author,
    mainEntityOfPage: url,
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }} />
      <Article post={post} site={site} more={more} />
    </>
  );
}
