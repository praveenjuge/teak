export const SUPPORTED_TARGETS = [
  "web",
  "docs",
  "cli",
  "extension",
  "core-worker",
] as const;

export type SupportedTarget = (typeof SUPPORTED_TARGETS)[number];

/**
 * The dotenv files each target's commands read. `bun run dev` hands every
 * surface its own values, so none of them is needed for the local stack; a
 * standalone build or `wrangler dev` reads them.
 */
export const TARGET_DOTENV_FILES: Record<SupportedTarget, string[]> = {
  web: ["apps/web/.env.local"],
  docs: [],
  cli: [],
  extension: ["apps/extension/.env.local"],
  "core-worker": ["apps/core-worker/.dev.vars"],
};

export const isSupportedTarget = (value: string): value is SupportedTarget =>
  (SUPPORTED_TARGETS as readonly string[]).includes(value);
