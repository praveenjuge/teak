/**
 * Site icons (favicons) for link cards, served from the files host so the
 * app never asks a third party about the sites a person saved. The Core
 * Worker fetches each icon once and keeps it in R2.
 */
export const FILES_SITE_ICON_PATH = "/__site-icons/v1" as const;

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/u;

/**
 * A hostname fit to name a site icon: lowercase letters, digits and
 * hyphens in dot-separated labels, at least one dot, no trailing dot, and
 * no IP address. Anything else is null.
 */
export const siteIconHost = (value: string | undefined): string | null => {
  const host =
    value
      ?.trim()
      .toLowerCase()
      .replace(/^www\./u, "") ?? "";
  if (host.length === 0 || host.length > 253) {
    return null;
  }
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => HOST_LABEL.test(label))) {
    return null;
  }
  const top = labels.at(-1) ?? "";
  return /^[0-9]+$/u.test(top) ? null : host;
};

/** The host a site icon path names, or null. */
export const parseSiteIconPath = (pathname: string): string | null => {
  const prefix = `${FILES_SITE_ICON_PATH}/`;
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const host = pathname.slice(prefix.length);
  return siteIconHost(host) === host ? host : null;
};

/** The icon link for a hostname on the given files origin. */
export const siteIconUrl = (
  filesOrigin: string,
  hostname: string | undefined
): string | undefined => {
  const host = siteIconHost(hostname);
  return host ? `${filesOrigin}${FILES_SITE_ICON_PATH}/${host}` : undefined;
};
