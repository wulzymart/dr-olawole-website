import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { PageHeader } from "@/components/dashboard/page-header";
import { BulkImport } from "@/components/dashboard/social/bulk-import";

export default async function BulkSchedulePage() {
  await requireAdmin();
  const { site } = await loadSettings();

  return (
    <>
      <PageHeader
        title="Bulk schedule"
        description="Turn a CSV of posts into scheduled posts, with a preview and per-line errors."
      />
      <BulkImport timezone={site.timezone} />
    </>
  );
}
