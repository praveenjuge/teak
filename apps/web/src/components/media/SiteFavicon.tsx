import { siteIconUrl } from "@teak/shared/files/siteIcons";
import { useState } from "react";
import { Globe } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";
import { filesOrigin } from "@/lib/public-env";
import { cn } from "@/lib/utils";

/**
 * A site's icon, from the files host (which asks Google once and keeps
 * it), so the browser never tells a third party what was saved.
 */
export function getFaviconUrl(hostname?: string): string | undefined {
  return siteIconUrl(filesOrigin(), hostname);
}

export function SiteFavicon({
  className,
  hostname,
}: {
  className?: string;
  hostname?: string;
}) {
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const src = getFaviconUrl(hostname);
  if (!src || failedFor === src) {
    return (
      <IconSvg
        aria-hidden="true"
        className={cn(
          "text-muted-foreground fallback:size-3.5 shrink-0",
          className
        )}
        icon={Globe}
      />
    );
  }
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementInteractions: a failed load swaps in the globe; the image isn't interactive
    <img
      alt=""
      className={cn(
        "fallback:size-3.5 fallback:rounded-[3px] shrink-0",
        className
      )}
      decoding="async"
      height={14}
      loading="lazy"
      onError={() => setFailedFor(src)}
      src={src}
      width={14}
    />
  );
}
