#!/usr/bin/env bun
import {
  ConfigProvider,
  Console,
  Effect,
  Exit,
  FileSystem,
  Option,
} from "effect";
import { workosWebConfig } from "../../apps/web/src/lib/workos-config";
import { runScript } from "../lib/runtime.ts";

const WEB_ENV_PATH = new URL("../../apps/web/.env.local", import.meta.url)
  .pathname;

export const REQUIRED_WEB_ENV_KEYS = ["VITE_PUBLIC_API_URL"] as const;

export const REQUIRED_WEB_AUTH_KEYS = [
  "WORKOS_CLIENT_ID",
  "WORKOS_COOKIE_PASSWORD",
  "VITE_PUBLIC_WORKOS_REDIRECT_URI",
] as const;

export interface EnvIssue {
  hint: string;
  key: string;
  problem: "missing" | "invalid-url" | "invalid-auth-config";
}

const parseDotenv = (content: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    if (!key || values.has(key)) {
      continue;
    }
    const value = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    values.set(key, value);
  }
  return values;
};

const EXPAND_ESCAPED_DOLLAR = "__TEAK_ESCAPED_DOLLAR__";

export const expandEnvReferences = (
  value: string,
  lookup: (name: string) => string | undefined
): string => {
  const unescaped = value.replace(/\\\$/g, EXPAND_ESCAPED_DOLLAR);
  const expanded = unescaped.replace(
    /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g,
    (_, braced: string | undefined, plain: string | undefined) =>
      lookup(braced ?? plain ?? "") ?? ""
  );
  return expanded.replaceAll(EXPAND_ESCAPED_DOLLAR, "$");
};

const isHttpUrl = (value: string): boolean => {
  const url = URL.parse(value);
  return url?.protocol === "http:" || url?.protocol === "https:";
};

export const validateWebEnvContent = (
  content: string,
  env: NodeJS.ProcessEnv = process.env
): EnvIssue[] => {
  const values = parseDotenv(content);
  const lookup = (name: string): string | undefined =>
    values.get(name) ?? env[name];
  const issues: EnvIssue[] = [];
  for (const key of REQUIRED_WEB_ENV_KEYS) {
    const raw = values.get(key);
    if (raw === undefined || raw === "") {
      issues.push({
        hint: `Add ${key} to apps/web/.env.local, or delete the file: bun run dev hands the web app its URLs.`,
        key,
        problem: "missing",
      });
      continue;
    }
    // Vite expands $VARIABLE / ${VARIABLE} references before assigning
    const value = expandEnvReferences(raw, lookup);
    if (!isHttpUrl(value)) {
      issues.push({
        key,
        problem: "invalid-url",
        hint: `${key} must be an http(s) URL (received "${value}").`,
      });
    }
  }
  const missingAuth = REQUIRED_WEB_AUTH_KEYS.filter((key) => !lookup(key));
  for (const key of missingAuth) {
    issues.push({
      hint: `Add ${key} to apps/web/.env.local from your WorkOS staging or development environment, or delete the file: bun run dev signs in through the WorkOS emulator.`,
      key,
      problem: "missing",
    });
  }
  if (missingAuth.length > 0) {
    return issues;
  }
  const authEnvironment = Object.fromEntries(
    [...REQUIRED_WEB_AUTH_KEYS, "NODE_ENV"].map((key) => [
      key,
      expandEnvReferences(lookup(key) ?? "", lookup),
    ])
  );
  const authConfig = Effect.runSyncExit(
    Effect.provideService(
      workosWebConfig,
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env: authEnvironment })
    )
  );
  if (Exit.isFailure(authConfig)) {
    issues.push({
      key: "WORKOS_CLIENT_ID",
      problem: "invalid-auth-config",
      hint: "Configure the same development WorkOS client as the Core Worker, a cookie password of at least 32 characters, and the app origin + /app/callback. Never use production credentials locally.",
    });
  }
  return issues;
};

export const formatEnvIssues = (issues: EnvIssue[]): string =>
  issues
    .map((issue) => `✗ ${issue.key}: ${issue.problem} — ${issue.hint}`)
    .join("\n");

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const content = yield* fs.readFileString(WEB_ENV_PATH).pipe(Effect.option);
  if (Option.isNone(content)) {
    yield* Console.error(
      "✗ apps/web/.env.local missing (bun run dev needs none; it hands the web app its URLs)"
    );
    return 1;
  }
  const issues = validateWebEnvContent(content.value);
  if (issues.length > 0) {
    yield* Console.error(formatEnvIssues(issues));
    return 1;
  }
  yield* Console.log(
    "✓ web env: API URL and WorkOS sign-in present and valid."
  );
  return 0;
});

if (import.meta.main) {
  runScript(main);
}
