import type { MetadataRoute } from "next";
import { PUBLIC_LAUNCH_MODE, PUBLIC_ROUTES } from "@/lib/featureFlags";

const SITE_URL = "https://app.lumare.io";

export default function sitemap(): MetadataRoute.Sitemap {
  const routes = PUBLIC_LAUNCH_MODE ? PUBLIC_ROUTES.filter((r) => r === "/flow" || r === "/options") : ["/"];
  return routes.map((route) => ({
    url: `${SITE_URL}${route}`,
    lastModified: new Date(),
    changeFrequency: "hourly" as const,
    priority: route === "/flow" ? 1 : 0.8,
  }));
}
