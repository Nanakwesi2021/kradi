import type { MetadataRoute } from "next";

/** Only opted-in public shop profiles may be crawled (each also sets its own robots meta). Everything else is private. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/shops/"], disallow: ["/api/", "/c", "/m", "/admin", "/org", "/connect", "/r/", "/dev"] }],
  };
}
