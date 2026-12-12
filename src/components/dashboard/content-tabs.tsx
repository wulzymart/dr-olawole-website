"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { VideoManager } from "./video-manager";
import { FaqManager } from "./faq-manager";
import { TestimonialManager } from "./testimonial-manager";
import type { Faq, Testimonial, Video } from "@/lib/types";

export function ContentTabs({ initialTab, videos, faqs, testimonials }: { initialTab: string; videos: Video[]; faqs: Faq[]; testimonials: Testimonial[] }) {
  const tab = ["videos", "faqs", "testimonials"].includes(initialTab) ? initialTab : "videos";
  return (
    <Tabs defaultValue={tab}>
      <TabsList className="mb-8 flex-wrap">
        <TabsTrigger value="videos">Videos</TabsTrigger>
        <TabsTrigger value="faqs">FAQs</TabsTrigger>
        <TabsTrigger value="testimonials">Testimonials</TabsTrigger>
      </TabsList>
      <TabsContent value="videos"><VideoManager videos={videos} /></TabsContent>
      <TabsContent value="faqs"><FaqManager faqs={faqs} /></TabsContent>
      <TabsContent value="testimonials"><TestimonialManager testimonials={testimonials} /></TabsContent>
    </Tabs>
  );
}
