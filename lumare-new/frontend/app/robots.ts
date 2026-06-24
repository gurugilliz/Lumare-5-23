import type { MetadataRoute } from "next";
import { PUBLIC_LAUNCH_MODE, PUBLIC_ROUTES } from "@/lib/featureFlags";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: PUBLIC_LAUNCH_MODE ? [...PUBLIC_ROUTES] : "/",
      disallow: PUBLIC_LAUNCH_MODE ? "/" : undefined,
    },
    sitemap: "https://app.lumare.io/sitemap.xml",
  };
}
