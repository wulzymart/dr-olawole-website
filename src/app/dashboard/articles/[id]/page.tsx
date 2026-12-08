import { notFound } from "next/navigation";
import { eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { posts } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/dashboard/page-header";
import { RepurposeButton } from "@/components/dashboard/repurpose-button";
import { PostEditor } from "@/components/dashboard/post-editor";

export default async function EditArticle({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAdmin();
  if (!z.uuid().safeParse(id).success) notFound();
  const [data] = await getDb().select().from(posts).where(eq(posts.id, id));
  if (!data) notFound();
  const cats = await getDb().selectDistinct({ category: posts.category }).from(posts).where(isNotNull(posts.category));
  const categories = cats.flatMap(({ category }) => category ? [category] : []);
  return (
    <>
      <PageHeader title="Edit article">
        <RepurposeButton articleId={data.id} published={data.status === "published"} />
      </PageHeader>
      <PostEditor key={data.id} post={data} categories={categories} />
    </>
  );
}
