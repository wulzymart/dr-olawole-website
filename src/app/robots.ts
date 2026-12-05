import type { MetadataRoute } from "next";
import { absoluteSiteUrl } from "@/lib/site-metadata";

export const dynamic = "force-dynamic";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/auth/"] },
    sitemap: absoluteSiteUrl("/sitemap.xml"),
  };
}
