#!/usr/bin/env bun

// Deploys a self-hosted Core Worker from apps/core-worker/self-host/wrangler.jsonc
// with the deployment's own values from self-host/.env, so a self-hoster
// never edits a committed config. Run it as `bun run deploy:self-host` from
// apps/core-worker; arguments after `--` go to `wrangler deploy` (for
// example `-- --dry-run --outdir /tmp/out`), except `--with-secrets`, which
// uploads self-host/.env.secrets with the deploy.

import { join } from "node:path";
import { Console, Effect, FileSystem, Result } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";

const WORKER_DIR = join(import.meta.dir, "../../apps/core-worker");
export const SELF_HOST_DIR = join(WORKER_DIR, "self-host");
export const SELF_HOST_CONFIG = "self-host/wrangler.jsonc";
// Wrangler writes the IDs of resources it provisions back into the config it
// deployed, so it deploys an ignored copy and the committed file never changes.
export const SELF_HOST_DEPLOY_CONFIG = "self-host/wrangler.deploy.jsonc";
export const WITH_SECRETS_FLAG = "--with-secrets";
const VARS_FILE = join(SELF_HOST_DIR, ".env");
const SECRETS_FILE = join(SELF_HOST_DIR, ".env.secrets");

// The paths the API and MCP edge proxy answers on (src/edge/apiProxy.ts).
export const API_ROUTE_PATHS = [
  "/api*",
  "/mcp*",
  "/.well-known/oauth-protected-resource*",
  "/.well-known/teak-oauth-clients.json*",
] as const;

const REQUIRED_KEYS = ["FILES_BASE"] as const;
const OPTIONAL_KEYS = [
  "API_PUBLIC_HOST",
  "WORKOS_AUTHKIT_DOMAIN",
  "INBOUND_EMAIL_DOMAIN",
  "POSTHOG_PROJECT_TOKEN",
  "AI_GATEWAY_ID",
] as const;
export const SELF_HOST_KEYS: readonly string[] = [
  ...REQUIRED_KEYS,
  ...OPTIONAL_KEYS,
];

const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const failWith = (message: string) => new ScriptFailure({ message });
const refuse = (message: string) => Result.fail(failWith(message));

export const parseEnvFile = (
  text: string
): Result.Result<Record<string, string>, ScriptFailure> => {
  const values: Record<string, string> = {};
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(
      line
    );
    if (!match) {
      return refuse(`Line ${index + 1} is not KEY=value`);
    }
    const [, key = "", rawValue = ""] = match;
    const quoted = /^(["'])(.*)\1$/.exec(rawValue);
    values[key] = quoted ? (quoted[2] ?? "") : rawValue.replace(/\s+#.*$/, "");
  }
  return Result.succeed(values);
};

const httpsOrigin = (
  key: string,
  value: string
): Result.Result<string, ScriptFailure> => {
  const url = URL.parse(value);
  if (!url) {
    return refuse(`${key} must be an https:// origin, got "${value}"`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    return refuse(
      `${key} must be an https:// origin with no path, got "${value}"`
    );
  }
  return Result.succeed(url.origin);
};

const hostname = (
  key: string,
  value: string
): Result.Result<string, ScriptFailure> => {
  const host = value.toLowerCase();
  return HOSTNAME.test(host)
    ? Result.succeed(host)
    : refuse(`${key} must be a hostname such as example.com, got "${value}"`);
};

export interface SelfHostDeployPlan {
  domains: string[];
  routes: string[];
  vars: Record<string, string>;
}

export const planSelfHostDeploy = (
  input: Record<string, string>
): Result.Result<SelfHostDeployPlan, ScriptFailure> =>
  Result.gen(function* () {
    const values = Object.fromEntries(
      Object.entries(input)
        .map(([key, value]) => [key, value.trim()] as const)
        .filter(([, value]) => value.length > 0)
    );
    const unknown = Object.keys(values).filter(
      (key) => !SELF_HOST_KEYS.includes(key)
    );
    if (unknown.length > 0) {
      return yield* refuse(
        `Unknown keys in self-host/.env: ${unknown.join(", ")}. Allowed: ${SELF_HOST_KEYS.join(", ")}`
      );
    }
    const missing = REQUIRED_KEYS.filter((key) => !values[key]);
    if (missing.length > 0) {
      return yield* refuse(`self-host/.env is missing ${missing.join(", ")}`);
    }

    const filesOrigin = yield* httpsOrigin(
      "FILES_BASE",
      values.FILES_BASE ?? ""
    );
    const vars: Record<string, string> = {
      FILES_BASE: filesOrigin,
    };

    const filesHost = new URL(filesOrigin).hostname;
    const domains = filesHost.endsWith(".workers.dev") ? [] : [filesHost];

    const routes: string[] = [];
    if (values.API_PUBLIC_HOST) {
      const apiHost = yield* hostname(
        "API_PUBLIC_HOST",
        values.API_PUBLIC_HOST
      );
      if (!values.WORKOS_AUTHKIT_DOMAIN) {
        return yield* refuse(
          "API_PUBLIC_HOST needs WORKOS_AUTHKIT_DOMAIN, the https origin of your WorkOS AuthKit domain"
        );
      }
      vars.API_PUBLIC_HOST = apiHost;
      vars.WORKOS_AUTHKIT_DOMAIN = yield* httpsOrigin(
        "WORKOS_AUTHKIT_DOMAIN",
        values.WORKOS_AUTHKIT_DOMAIN
      );
      routes.push(...API_ROUTE_PATHS.map((path) => `${apiHost}${path}`));
    } else if (values.WORKOS_AUTHKIT_DOMAIN) {
      return yield* refuse(
        "WORKOS_AUTHKIT_DOMAIN takes effect only with API_PUBLIC_HOST"
      );
    }

    if (values.INBOUND_EMAIL_DOMAIN) {
      vars.INBOUND_EMAIL_DOMAIN = yield* hostname(
        "INBOUND_EMAIL_DOMAIN",
        values.INBOUND_EMAIL_DOMAIN
      );
    }
    for (const key of ["POSTHOG_PROJECT_TOKEN", "AI_GATEWAY_ID"] as const) {
      if (values[key]) {
        vars[key] = values[key];
      }
    }
    return { domains, routes, vars };
  });

export const selfHostDeployArgs = (
  plan: SelfHostDeployPlan,
  options: { passthrough?: string[]; secretsFile?: string } = {}
): string[] => [
  "deploy",
  "--config",
  SELF_HOST_DEPLOY_CONFIG,
  ...Object.entries(plan.vars).flatMap(([key, value]) => [
    "--var",
    `${key}:${value}`,
  ]),
  ...plan.domains.flatMap((domain) => ["--domain", domain]),
  ...plan.routes.flatMap((route) => ["--route", route]),
  ...(options.secretsFile ? ["--secrets-file", options.secretsFile] : []),
  ...(options.passthrough ?? []),
];

const main = Effect.fn("selfHostDeploy")(function* (argv: string[]) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(VARS_FILE))) {
    return yield* failWith(
      "Missing apps/core-worker/self-host/.env. Copy self-host/example.env to self-host/.env and fill it in."
    );
  }
  const vars = yield* fs.readFileString(VARS_FILE);
  const plan = yield* Effect.fromResult(
    Result.flatMap(parseEnvFile(vars), planSelfHostDeploy)
  );
  const passthrough = argv.filter((arg) => arg !== "--");
  // Every upload overwrites the Worker's values, so the file goes up only
  // when asked: a secret rotated later with `wrangler secret put` stays put.
  const withSecrets = passthrough.includes(WITH_SECRETS_FLAG);
  const hasSecretsFile = yield* fs.exists(SECRETS_FILE);
  if (withSecrets && !hasSecretsFile) {
    return yield* failWith(
      `${WITH_SECRETS_FLAG} needs apps/core-worker/self-host/.env.secrets.`
    );
  }
  if (!withSecrets && hasSecretsFile) {
    yield* Console.log(
      `Not uploading self-host/.env.secrets; pass ${WITH_SECRETS_FLAG} to upload it.`
    );
  }
  yield* fs.copyFile(
    join(WORKER_DIR, SELF_HOST_CONFIG),
    join(WORKER_DIR, SELF_HOST_DEPLOY_CONFIG)
  );
  const args = selfHostDeployArgs(plan, {
    passthrough: passthrough.filter((arg) => arg !== WITH_SECRETS_FLAG),
    secretsFile: withSecrets ? "self-host/.env.secrets" : undefined,
  });
  yield* Console.log(`wrangler ${args.join(" ")}`);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.exitCode(
    ChildProcess.make("bunx", ["wrangler", ...args], {
      cwd: WORKER_DIR,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
