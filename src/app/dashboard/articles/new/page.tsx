import { isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { posts } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/dashboard/page-header";
import { PostEditor } from "@/components/dashboard/post-editor";

export default async function NewArticle() {
  await requireAdmin();
  const rows = await getDb().selectDistinct({ category: posts.category }).from(posts).where(isNotNull(posts.category));
  const categories = rows.flatMap(({ category }) => category ? [category] : []);
  return (
    <>
      <PageHeader title="New article" />
      <PostEditor categories={categories} />
    </>
  );
}
