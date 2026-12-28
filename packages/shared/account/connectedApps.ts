import type { OAuthSurface } from "./oauthSurfaces";

/** Teak's own OAuth apps, as Settings lists them. */
const SURFACE_NAMES: Record<OAuthSurface, string> = {
  cli: "Teak CLI",
  raycast: "Raycast",
  chrome: "Chrome extension",
  firefox: "Firefox extension",
};

const HOST_NAMES: Record<string, string> = {
  "chatgpt.com": "ChatGPT",
  "claude.ai": "Claude",
};

const UNKNOWN_APP = "External app";
const CLAUDE_CODE = "/claude-code-";

/**
 * What to call a connected app. An AI app's client id can be the address of
 * its own metadata, which the sign-in service read, so its host names it. An
 * app that registered itself only has a name it chose, which proves nothing.
 */
export function connectedAppName(
  clientId: string,
  surface?: OAuthSurface
): string {
  if (surface) {
    return SURFACE_NAMES[surface];
  }
  const url = URL.parse(clientId);
  if (url?.protocol !== "https:") {
    return UNKNOWN_APP;
  }
  const { host, pathname } = url;
  return host === "claude.ai" && pathname.includes(CLAUDE_CODE)
    ? "Claude Code"
    : (HOST_NAMES[host] ?? host);
}
