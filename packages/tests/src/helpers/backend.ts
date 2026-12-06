import { type AppApiClient, appApiClient } from "@teak/scripts/lib/app-api";
import { env } from "./env";

// How a spec reads and writes an account behind the app's back: the
// backend's app API, called as the signed-in user, the same origin the web app calls,
// so a spec checks what the app wrote where the app wrote it.

export type BackendClient = AppApiClient;

/** The stack's API, signed in with an AuthKit session token. */
export const backendClient = (token: string): BackendClient =>
  appApiClient(env.apiUrl, token);
