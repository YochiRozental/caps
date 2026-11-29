import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  return ["", "/booking", "/pricing", "/gallery", "/terms", "/privacy", "/cancellation-policy", "/accessibility", "/cancel-transaction"].map((p) => ({ url: `${SITE_URL}${p}` }));
}
