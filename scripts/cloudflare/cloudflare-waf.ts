#!/usr/bin/env bun
/**
 * Applies the WAF custom rules in `apps/core-worker/waf/rules.ts` to the
 * teakvault.com zone through the Cloudflare Rulesets API.
 *
 * Only rules whose `ref` starts with WAF_RULE_REF_PREFIX are created,
 * updated or deleted; every other custom rule in the zone is left as it is.
 *
 * Needs CLOUDFLARE_API_TOKEN with Zone: Read and Zone WAF: Edit on the zone
 * (Zone WAF: Read is enough without --apply).
 *
 * Usage: bun run waf            # show what would change (no writes)
 *        bun run waf --check    # same, exit 1 when the zone has drifted
 *        bun run waf --apply    # make the changes
 */

import { Console, Effect, Schema } from "effect";
import {
  WAF_RULE_REF_PREFIX,
  WAF_RULES,
  WAF_ZONE_NAME,
  type WafRule,
} from "../../apps/core-worker/waf/rules";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  AnyResult,
  CloudflareApi,
  CloudflareCallFailed,
} from "./cloudflare-client.ts";

const PHASE = "http_request_firewall_custom";

const LiveRule = Schema.Struct({
  action: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  expression: Schema.optional(Schema.String),
  id: Schema.String,
  ref: Schema.optional(Schema.String),
});
export type LiveRule = typeof LiveRule.Type;

const Zones = Schema.Array(Schema.Struct({ id: Schema.String }));
const Entrypoint = Schema.Struct({
  id: Schema.String,
  rules: Schema.optional(Schema.Array(LiveRule)),
});

export interface WafPlan {
  create: WafRule[];
  remove: LiveRule[];
  unchanged: WafRule[];
  update: { id: string; rule: WafRule }[];
}

const sameRule = (live: LiveRule, rule: WafRule): boolean =>
  live.action === rule.action &&
  live.description === rule.description &&
  live.enabled === rule.enabled &&
  live.expression === rule.expression;

export const planWafChanges = (
  live: readonly LiveRule[],
  desired: readonly WafRule[]
): WafPlan => {
  const managed = live.filter((rule) =>
    rule.ref?.startsWith(WAF_RULE_REF_PREFIX)
  );
  const plan: WafPlan = { create: [], remove: [], unchanged: [], update: [] };
  for (const rule of desired) {
    const current = managed.find((candidate) => candidate.ref === rule.ref);
    if (!current) {
      plan.create.push(rule);
    } else if (sameRule(current, rule)) {
      plan.unchanged.push(rule);
    } else {
      plan.update.push({ id: current.id, rule });
    }
  }
  plan.remove = managed.filter(
    (rule) => !desired.some((wanted) => wanted.ref === rule.ref)
  );
  return plan;
};

export const hasChanges = (plan: WafPlan): boolean =>
  plan.create.length + plan.update.length + plan.remove.length > 0;

const ruleBody = ({
  action,
  description,
  enabled,
  expression,
  ref,
}: WafRule) => ({
  action,
  description,
  enabled,
  expression,
  ref,
});

export const syncWafRules = Effect.fn("syncWafRules")(function* (options: {
  apply: boolean;
  desired?: readonly WafRule[];
}) {
  const desired = options.desired ?? WAF_RULES;
  const { call } = yield* CloudflareApi;

  const zones = yield* call(
    "GET",
    `/zones?name=${encodeURIComponent(WAF_ZONE_NAME)}`,
    { result: Zones }
  );
  const zoneId = zones.result?.[0]?.id;
  if (!zoneId) {
    return yield* new CloudflareCallFailed({
      message: `Zone ${WAF_ZONE_NAME} is not visible to this token`,
    });
  }
  const entrypointPath = `/zones/${zoneId}/rulesets/phases/${PHASE}/entrypoint`;
  // Cloudflare answers 404 for a phase entrypoint that has no rules yet.
  const entrypoint = yield* call("GET", entrypointPath, {
    allowMissing: true,
    result: Entrypoint,
  });
  const plan = planWafChanges(entrypoint.result?.rules ?? [], desired);

  for (const rule of plan.create) {
    yield* Console.log(`create  ${rule.ref}`);
  }
  for (const { rule } of plan.update) {
    yield* Console.log(`update  ${rule.ref}`);
  }
  for (const rule of plan.remove) {
    yield* Console.log(`delete  ${rule.ref}`);
  }
  for (const rule of plan.unchanged) {
    yield* Console.log(`same    ${rule.ref}`);
  }
  if (!(options.apply && hasChanges(plan))) {
    return plan;
  }

  const rulesetId = entrypoint.result?.id;
  if (!rulesetId) {
    yield* call("PUT", entrypointPath, {
      body: { rules: plan.create.map(ruleBody) },
      result: AnyResult,
    });
    return plan;
  }
  const rulesPath = `/zones/${zoneId}/rulesets/${rulesetId}/rules`;
  for (const rule of plan.create) {
    yield* call("POST", rulesPath, { body: ruleBody(rule), result: AnyResult });
  }
  for (const { id, rule } of plan.update) {
    yield* call("PATCH", `${rulesPath}/${id}`, {
      body: ruleBody(rule),
      result: AnyResult,
    });
  }
  for (const rule of plan.remove) {
    yield* call("DELETE", `${rulesPath}/${rule.id}`, { result: AnyResult });
  }
  return plan;
});

const main = Effect.fn("waf")(function* (argv: string[]) {
  const args = new Set(argv);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    return yield* new ScriptFailure({
      code: 2,
      message:
        "CLOUDFLARE_API_TOKEN is not set (Zone: Read and Zone WAF: Edit on teakvault.com).",
    });
  }
  const apply = args.has("--apply");
  const plan = yield* syncWafRules({ apply }).pipe(
    Effect.provide(CloudflareApi.layer(token)),
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  if (!apply && hasChanges(plan)) {
    yield* Console.log("Dry run: re-run with --apply to make these changes.");
    if (args.has("--check")) {
      return 1;
    }
  }
  return 0;
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
