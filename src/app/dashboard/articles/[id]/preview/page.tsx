import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { Article } from "@/components/site/article";
import { requireAdmin } from "@/lib/auth";
import { getSite } from "@/lib/data";
import { getDb } from "@/lib/db";
import { posts } from "@/lib/db/schema";

export const metadata: Metadata = { title: "Article preview", robots: { index: false, follow: false } };

export default async function ArticlePreview({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [[post], site] = await Promise.all([
    getDb().select().from(posts).where(eq(posts.id, id)),
    getSite(),
  ]);
  if (!post) notFound();

  return (
    <>
      <div className="flex items-center justify-between gap-4 rounded-xl bg-mint-100 px-5 py-3 text-sm text-pine-900">
        <p className="font-semibold">Preview of the saved {post.status === "draft" ? "draft" : "article"}</p>
        <Link href={`/dashboard/articles/${post.id}`} className="font-semibold underline underline-offset-4">
          Back to editing
        </Link>
      </div>
      <Article post={post} site={site} />
    </>
  );
}
