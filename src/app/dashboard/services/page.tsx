import { getDb } from "@/lib/db";
import { services } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { PageHeader } from "@/components/dashboard/page-header";
import { ServiceManager } from "@/components/dashboard/service-manager";

export default async function ServicesPage() {
  await requireAdmin();
  const data = await getDb().select().from(services).orderBy(services.sort_order, services.duration_minutes);
  return (
    <>
      <PageHeader title="Prices and durations" description="The consultation options patients choose from. Set a naira price for Nigeria and a dollar price for everywhere else." />
      <ServiceManager services={data} />
    </>
  );
}
