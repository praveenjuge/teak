import { resolve } from "node:path";
import { describe, expect, it, test } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { unstable_readConfig } from "wrangler";
import {
  API_PROXY_MAX_BODY_BYTES,
  upstreamPathFor,
} from "../../apps/core-worker/src/edge/apiProxy";
import {
  declaredLengthOver,
  FILES_HOST,
  SCANNER_PATHS,
  WAF_RULE_REF_PREFIX,
  WAF_RULES,
  WAF_ZONE_NAME,
  type WafRule,
} from "../../apps/core-worker/waf/rules";
import {
  type LiveRule,
  planWafChanges,
  syncWafRules,
} from "./cloudflare-waf.ts";
import { fakeCloudflare } from "./fakeCloudflare.ts";

const rule = (name: string, expression = "true"): WafRule => ({
  action: "block",
  description: `rule ${name}`,
  enabled: true,
  expression,
  ref: `${WAF_RULE_REF_PREFIX}${name}`,
});

const live = (id: string, wafRule: WafRule): LiveRule => ({ id, ...wafRule });

describe("planning", () => {
  test("creates missing rules, updates changed ones and deletes retired ones", () => {
    const plan = planWafChanges(
      [
        live("r1", rule("same")),
        live("r2", rule("changed", "false")),
        live("r3", rule("retired")),
      ],
      [rule("same"), rule("changed"), rule("new")]
    );
    expect(plan.create.map((r) => r.ref)).toEqual([
      `${WAF_RULE_REF_PREFIX}new`,
    ]);
    expect(plan.update).toEqual([{ id: "r2", rule: rule("changed") }]);
    expect(plan.remove.map((r) => r.id)).toEqual(["r3"]);
    expect(plan.unchanged.map((r) => r.ref)).toEqual([
      `${WAF_RULE_REF_PREFIX}same`,
    ]);
  });

  test("never plans changes to rules it does not own", () => {
    const plan = planWafChanges(
      [
        { id: "mine", ...rule("old") },
        { id: "dashboard", ref: "my-own-rule", expression: "true" },
        { id: "unnamed", expression: "true" },
      ],
      []
    );
    expect(plan.remove.map((r) => r.id)).toEqual(["mine"]);
  });
});

const cloudflare = (
  entrypoint: { id: string; rules: LiveRule[] } | null,
  options: { missingWrites?: boolean } = {}
) => {
  const api = fakeCloudflare(({ method, path }) => {
    if (path.startsWith("/zones?name=")) {
      return [{ id: "zone1" }];
    }
    if (method === "GET" && path.endsWith("/entrypoint") && !entrypoint) {
      return new Response("{}", { status: 404 });
    }
    if (method !== "GET" && options.missingWrites) {
      return Response.json(
        { success: false, errors: [{ message: "not found" }] },
        { status: 404 }
      );
    }
    return entrypoint ?? {};
  });
  const writes = () => api.calls.filter((call) => call.method !== "GET");
  return { layer: api.layer, writes };
};

describe("syncing a zone", () => {
  it.effect("a dry run reads but never writes", () =>
    Effect.gen(function* () {
      const { layer, writes } = cloudflare({ id: "rs1", rules: [] });
      const plan = yield* syncWafRules({
        apply: false,
        desired: [rule("new")],
      }).pipe(Effect.provide(layer));
      expect(plan.create).toHaveLength(1);
      expect(writes()).toEqual([]);
    })
  );

  it.effect(
    "edits rule by rule when the zone already has custom rules, leaving others alone",
    () =>
      Effect.gen(function* () {
        const { layer, writes } = cloudflare({
          id: "rs1",
          rules: [
            { id: "dashboard", ref: "someone-else", expression: "true" },
            live("r2", rule("changed", "false")),
            live("r3", rule("retired")),
          ],
        });
        yield* syncWafRules({
          apply: true,
          desired: [rule("changed"), rule("new")],
        }).pipe(Effect.provide(layer));
        expect(writes()).toEqual([
          {
            method: "POST",
            path: "/zones/zone1/rulesets/rs1/rules",
            body: rule("new"),
          },
          {
            method: "PATCH",
            path: "/zones/zone1/rulesets/rs1/rules/r2",
            body: rule("changed"),
          },
          {
            method: "DELETE",
            path: "/zones/zone1/rulesets/rs1/rules/r3",
            body: undefined,
          },
        ]);
      })
  );
});

describe("failed writes", () => {
  it.effect("an apply whose write finds nothing fails instead of passing", () =>
    Effect.gen(function* () {
      const { layer } = cloudflare(
        { id: "rs1", rules: [live("r2", rule("changed", "false"))] },
        { missingWrites: true }
      );
      const error = yield* syncWafRules({
        apply: true,
        desired: [rule("changed")],
      }).pipe(Effect.provide(layer), Effect.flip);
      expect(error.message).toContain("PATCH");
    })
  );
});

describe("the managed rules", () => {
  test("the rules cover exactly the API requests the Worker proxies", () => {
    expect(WAF_ZONE_NAME).toBe(
      unstable_readConfig({
        config: resolve(
          import.meta.dir,
          "../../apps/core-worker/wrangler.jsonc"
        ),
      }).vars.API_PUBLIC_HOST as string
    );
    for (const path of ["/api", "/api/v1/cards", "/mcp", "/mcp/x"]) {
      expect(upstreamPathFor(path)).not.toBeNull();
    }
    for (const path of ["/apis", "/mcpfoo"]) {
      expect(upstreamPathFor(path)).toBeNull();
    }
  });

  test("the scanner rule covers the files host the Worker serves", () => {
    const config = unstable_readConfig({
      config: resolve(import.meta.dir, "../../apps/core-worker/wrangler.jsonc"),
    });
    const patterns = (config.routes ?? []).map((route) =>
      typeof route === "string" ? route : route.pattern
    );
    expect(patterns).toContain(FILES_HOST);
    const scanner = WAF_RULES.find(
      (rule) => rule.ref === `${WAF_RULE_REF_PREFIX}scanner-paths`
    );
    expect(scanner?.expression).toContain(`http.host eq "${FILES_HOST}"`);
    expect(scanner?.expression).toContain(SCANNER_PATHS);
    // OAuth discovery and stored files stay reachable.
    expect(SCANNER_PATHS).toContain(
      'not http.request.uri.path contains "/.well-known/"'
    );
    expect(SCANNER_PATHS).toContain(
      'not starts_with(http.request.uri.path, "/users/")'
    );
  });

  test("the body rule blocks at exactly the Worker's own body limit", () => {
    const [oversized] = WAF_RULES;
    expect(oversized?.expression).toContain(
      declaredLengthOver(API_PROXY_MAX_BODY_BYTES)
    );
    expect(declaredLengthOver(20_000_000)).toBe(
      '(not starts_with(http.request.headers["content-length"][0], "0") and (len(http.request.headers["content-length"][0]) gt 8 or (len(http.request.headers["content-length"][0]) eq 8 and http.request.headers["content-length"][0] gt "20000000")))'
    );
  });
});
