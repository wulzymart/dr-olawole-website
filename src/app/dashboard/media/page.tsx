import { MediaLibrary } from "@/components/dashboard/media-library";
import { PageHeader } from "@/components/dashboard/page-header";

export default function MediaPage() {
  return (
    <>
      <PageHeader title="Media" description="Find images and videos to reuse on the website." />
      <MediaLibrary />
    </>
  );
}
