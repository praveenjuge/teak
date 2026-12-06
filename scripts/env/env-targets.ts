import type { EnvProfile } from "./env-contract-types.ts";

export const SUPPORTED_TARGETS = [
  "web",
  "docs",
  "cli",
  "extension",
  "core-worker",
] as const;

export type SupportedTarget = (typeof SUPPORTED_TARGETS)[number];

export interface TargetSpec {
  dotenvFiles: string[];
  note: string;
  profiles: EnvProfile[];
  target: SupportedTarget;
}

export const TARGET_SPECS: Record<SupportedTarget, TargetSpec> = {
  web: {
    target: "web",
    profiles: ["local", "preview", "production"],
    dotenvFiles: ["apps/web/.env.local"],
    note: "TanStack Start app. `bun run dev` runs it on this checkout's local Core Worker and signs in through the WorkOS emulator; no dotenv needed.",
  },
  docs: {
    target: "docs",
    profiles: ["local", "preview", "production"],
    dotenvFiles: [],
    note: "Documentation site. No local dotenv; defaults and flags apply.",
  },
  cli: {
    target: "cli",
    profiles: ["local", "preview", "production"],
    dotenvFiles: [],
    note: "CLI reads TEAK_* overrides from the shell; no local dotenv file.",
  },
  extension: {
    target: "extension",
    profiles: ["local", "preview", "production"],
    dotenvFiles: ["apps/extension/.env.local"],
    note: "Chrome extension. `bun run dev extension` points it at this checkout's local Core Worker API; a standalone build reads VITE_PUBLIC_API_URL from the shell or .env.local.",
  },
  "core-worker": {
    target: "core-worker",
    profiles: ["local", "preview", "production"],
    dotenvFiles: ["apps/core-worker/.dev.vars"],
    note: "Cloudflare Worker. `bun run dev` runs it on the local stack with its own values; a standalone `wrangler dev` reads local secrets from .dev.vars.",
  },
};

export const isSupportedTarget = (value: string): value is SupportedTarget =>
  (SUPPORTED_TARGETS as readonly string[]).includes(value);

export const getTargetSpec = (target: SupportedTarget): TargetSpec =>
  TARGET_SPECS[target];

export const isSupportedCombo = (target: string, profile: string): boolean => {
  if (!isSupportedTarget(target)) {
    return false;
  }
  return (TARGET_SPECS[target].profiles as readonly string[]).includes(profile);
};

export const SUPPORTED_DOTENV_FILES: readonly string[] = [
  ...new Set(
    (Object.values(TARGET_SPECS) as TargetSpec[]).flatMap(
      (spec) => spec.dotenvFiles
    )
  ),
];
