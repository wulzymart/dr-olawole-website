"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VideoManager } from "./video-manager";
import { FaqManager } from "./faq-manager";
import type { Faq, Video } from "@/lib/types";

export function ContentTabs({ initialTab, videos, faqs }: { initialTab: string; videos: Video[]; faqs: Faq[] }) {
  const tab = ["videos", "faqs"].includes(initialTab) ? initialTab : "videos";
  return (
    <Tabs defaultValue={tab}>
      <TabsList className="mb-8 flex-wrap">
        <TabsTrigger value="videos">Videos</TabsTrigger>
        <TabsTrigger value="faqs">FAQs</TabsTrigger>
      </TabsList>
      <TabsContent value="videos"><VideoManager videos={videos} /></TabsContent>
      <TabsContent value="faqs"><FaqManager faqs={faqs} /></TabsContent>
    </Tabs>
  );
}
