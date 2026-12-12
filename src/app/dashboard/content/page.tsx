import { requireAdmin } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { faqs, testimonials, videos } from "@/lib/db/schema";
import { PageHeader } from "@/components/dashboard/page-header";
import { ContentTabs } from "@/components/dashboard/content-tabs";

export default async function ContentPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  await requireAdmin();
  const { tab } = await searchParams;
  const [videoRows, faqRows, testimonialRows] = await Promise.all([
    getDb().select().from(videos).orderBy(videos.sort_order, videos.created_at),
    getDb().select().from(faqs).orderBy(faqs.sort_order, faqs.created_at),
    getDb().select().from(testimonials).orderBy(testimonials.sort_order, testimonials.created_at),
  ]);
  return (
    <>
      <PageHeader title="Website content" description="Videos, FAQs, testimonials and the newsletter that appear on your public site." />
      <ContentTabs initialTab={tab ?? "videos"} videos={videoRows} faqs={faqRows} testimonials={testimonialRows} />
    </>
  );
}
