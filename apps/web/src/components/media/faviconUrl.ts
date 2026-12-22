import { siteIconUrl } from "@teak/shared/files/siteIcons";
import { filesOrigin } from "@/lib/public-env";

/**
 * A site's icon, from the files host (which asks Google once and keeps
 * it), so the browser never tells a third party what was saved.
 */
export const getFaviconUrl = (hostname?: string): string | undefined =>
  siteIconUrl(filesOrigin(), hostname);
