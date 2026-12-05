import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    agentUpgrade: "security",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    // Preserve display of saved public image links from the previous platform.
    remotePatterns: [{ protocol: "https", hostname: "*.supabase.co", pathname: "/storage/v1/object/public/media/**" }],
  },
  // Every client can read route metadata from the initial document head.
  htmlLimitedBots: /.*/,
  async headers() {
    return ["/account/:path*", "/dashboard/:path*", "/booking/:path*", "/login", "/signup", "/forgot-password", "/reset-password"]
      .map((source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }));
  },
  poweredByHeader: false,
};

export default nextConfig;
