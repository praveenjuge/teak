import { workosResourcesFor } from "@teak/shared/account/workosResources";
import type { AuthDiscovery } from "./authDiscovery";

/** Base64url without padding, as PKCE and OAuth state use it. */
export const base64Url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/[=]+$/, "");
};

/** The API audience tokens are asked for, from the discovered resource. */
export const apiResource = (auth: AuthDiscovery) =>
  workosResourcesFor(auth.resource).api;
