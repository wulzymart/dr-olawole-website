import Image from "next/image";
import Link from "next/link";
import { DateTime } from "luxon";
import { ArticleImage } from "@/components/site/article-image";
import { Button } from "@/components/ui/button";
import { coverImageUrl } from "@/lib/article-urls";
import { sanitizeRich } from "@/lib/sanitize";
import { articlePath } from "@/lib/site-metadata";
import type { Post, SiteSettings } from "@/lib/types";

type Props = { post: Post; site: SiteSettings; more?: Pick<Post, "id" | "slug" | "title" | "excerpt">[] };

export function Article({ post, site, more = [] }: Props) {
  const date = post.published_at ? DateTime.fromISO(post.published_at).toFormat("d LLLL yyyy") : "";
  return (
    <article>
      <header className="mx-auto max-w-4xl px-5 pb-10 pt-14 sm:px-8 lg:pt-20">
        {post.category && (
          <Link href={`/articles?category=${encodeURIComponent(post.category)}`} className="text-sm font-semibold text-coral-700 hover:underline">
            {post.category}
          </Link>
        )}
        <h1 className="display-1 mt-3 !text-[clamp(2.3rem,1.5rem+3.6vw,4.25rem)]">{post.title}</h1>
        {post.excerpt && <p className="lede mt-6 measure">{post.excerpt}</p>}
        <div className="mt-8 flex items-center gap-4">
          <Image src={site.photo_url ?? "/images/doctor.jpg"} alt="" width={96} height={96} className="size-12 rounded-full object-cover object-top" />
          <p className="text-sm leading-tight">
            <span className="block font-semibold">Written by {site.doctor_name}</span>
            <span className="text-muted-foreground">{date && `${date}, `}{post.reading_minutes} min read</span>
          </p>
        </div>
      </header>

      {coverImageUrl(post) && (
        <div className="mx-auto max-w-6xl px-5 sm:px-8">
          <ArticleImage post={post} width={1600} height={900} preload sizes="(min-width: 1152px) 1100px, 100vw" className="aspect-[16/9] w-full rounded-3xl object-cover" />
        </div>
      )}

      <div className="mx-auto max-w-[44rem] px-5 py-14 sm:px-8">
        <div className="rich" dangerouslySetInnerHTML={{ __html: sanitizeRich(post.content_html) }} />
        <p className="mt-14 rounded-2xl bg-mint-100 p-6 text-sm text-pine-800">
          This article is for general education and is not a substitute for personal medical advice. If you are worried about your health, book a consultation or see a doctor in person. In an emergency, go to the nearest hospital.
        </p>
        <div className="mt-10 flex flex-col items-start gap-4 rounded-3xl bg-pine-900 p-8 text-cream sm:flex-row sm:items-center sm:justify-between">
          <p className="font-display text-2xl font-semibold leading-snug">Want advice for your own situation?</p>
          <Button asChild variant="coral"><Link href="/book">Book a consultation</Link></Button>
        </div>
      </div>

      {more.length > 0 && (
        <section className="border-t border-border bg-white">
          <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8">
            <h2 className="display-3">Keep reading</h2>
            <div className="mt-10 grid gap-8 md:grid-cols-3">
              {more.map((p) => (
                <Link key={p.id} href={articlePath(p.slug)} className="group block">
                  <h3 className="font-display text-xl font-semibold leading-snug group-hover:underline">{p.title}</h3>
                  <p className="mt-2 line-clamp-2 text-muted-foreground">{p.excerpt}</p>
                </Link>
              ))}
            </div>
          </div>
        </section>
      )}
    </article>
  );
}
