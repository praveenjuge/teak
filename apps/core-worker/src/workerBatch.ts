import { createPostHogBatch } from "@teak/shared/posthog";
import packageJson from "../package.json";

/** The env a Worker batch reads its token from. */
interface TelemetryEnvVars {
  POSTHOG_PROJECT_TOKEN?: string;
}

/**
 * The batch every event the Worker sends about itself goes in: its exceptions
 * and the workflow events (`workflows/telemetry.ts`).
 */
export const createWorkerBatch = (
  env: TelemetryEnvVars,
  options: { fetch?: typeof fetch } = {}
) =>
  createPostHogBatch({
    ...(options.fetch ? { fetch: options.fetch } : {}),
    lib: "teak-files-worker",
    libVersion: packageJson.version,
    platform: "node:javascript",
    token: env.POSTHOG_PROJECT_TOKEN,
  });

/** The properties every Worker event carries beside its own. */
export const workerEventProperties = (
  properties: object
): Record<string, unknown> => ({
  ...properties,
  $app_version: packageJson.version,
  surface: "files-worker",
});
