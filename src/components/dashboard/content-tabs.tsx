"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VideoManager } from "./video-manager";
import type { Video } from "@/lib/types";

export function ContentTabs({ initialTab, videos }: { initialTab: string; videos: Video[] }) {
  const tab = ["videos"].includes(initialTab) ? initialTab : "videos";
  return (
    <Tabs defaultValue={tab}>
      <TabsList className="mb-8 flex-wrap">
        <TabsTrigger value="videos">Videos</TabsTrigger>
      </TabsList>
      <TabsContent value="videos"><VideoManager videos={videos} /></TabsContent>
    </Tabs>
  );
}
