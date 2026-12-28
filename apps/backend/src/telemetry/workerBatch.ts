import { createPostHogBatch } from "@teak/api/posthog";
import packageJson from "../../package.json";

interface TelemetryEnvVars {
  POSTHOG_PROJECT_TOKEN?: string;
}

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

export const workerEventProperties = (
  properties: object
): Record<string, unknown> => ({
  ...properties,
  $app_version: packageJson.version,
  surface: "files-worker",
});
