import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import {
  API_ROUTE_PATHS,
  parseEnvFile,
  planSelfHostDeploy,
  SELF_HOST_DIR,
  SELF_HOST_KEYS,
} from "./self-host-deploy";

const REQUIRED = {
  FILES_BASE: "https://files.example.com",
};

describe("parseEnvFile", () => {
  test("reads KEY=value lines, quotes, exports and comments", () => {
    expect(
      Result.getOrThrow(
        parseEnvFile(
          [
            "# comment",
            "",
            "A=one",
            "export B = two",
            'C="three # not a comment"',
            "D='four'",
            "E=five # trailing comment",
          ].join("\n")
        )
      )
    ).toEqual({
      A: "one",
      B: "two",
      C: "three # not a comment",
      D: "four",
      E: "five",
    });
  });

  test("rejects a line that isn't KEY=value", () => {
    expect(() => Result.getOrThrow(parseEnvFile("A=1\nnot a pair"))).toThrow(
      "Line 2"
    );
  });

  test("the committed example parses and names only known keys", () => {
    const example = readFileSync(join(SELF_HOST_DIR, "example.env"), "utf8");
    const values = Result.getOrThrow(parseEnvFile(example));
    for (const key of Object.keys(values)) {
      expect(SELF_HOST_KEYS).toContain(key);
    }
    const commented = [...example.matchAll(/^# ([A-Z_]+)=/gm)].map(
      (match) => match[1]
    );
    expect([...Object.keys(values), ...commented].sort()).toEqual(
      [...SELF_HOST_KEYS].sort()
    );
    expect(() => Result.getOrThrow(planSelfHostDeploy(values))).not.toThrow();
  });
});

describe("planSelfHostDeploy", () => {
  test("the minimum: a custom files domain", () => {
    expect(Result.getOrThrow(planSelfHostDeploy(REQUIRED))).toEqual({
      domains: ["files.example.com"],
      routes: [],
      vars: { FILES_BASE: "https://files.example.com" },
    });
  });

  test("a workers.dev files origin attaches no custom domain", () => {
    expect(
      Result.getOrThrow(
        planSelfHostDeploy({
          ...REQUIRED,
          FILES_BASE: "https://teak-backend.someone.workers.dev/",
        })
      )
    ).toMatchObject({
      domains: [],
      vars: {
        FILES_BASE: "https://teak-backend.someone.workers.dev",
      },
    });
  });

  test("the API host adds the edge proxy's routes", () => {
    const plan = Result.getOrThrow(
      planSelfHostDeploy({
        ...REQUIRED,
        API_PUBLIC_HOST: "Example.com",
        WORKOS_AUTHKIT_DOMAIN: "https://example.authkit.app",
      })
    );
    expect(plan.routes).toEqual(API_ROUTE_PATHS.map((p) => `example.com${p}`));
    expect(plan.vars).toMatchObject({
      API_PUBLIC_HOST: "example.com",
      WORKOS_AUTHKIT_DOMAIN: "https://example.authkit.app",
    });
  });

  test("blank values count as unset and optional vars pass through", () => {
    const plan = Result.getOrThrow(
      planSelfHostDeploy({
        ...REQUIRED,
        API_PUBLIC_HOST: "  ",
        INBOUND_EMAIL_DOMAIN: "in.example.com",
        AI_GATEWAY_ID: "teak",
        POSTHOG_PROJECT_TOKEN: "",
      })
    );
    expect(plan.routes).toEqual([]);
    expect(plan.vars).toEqual({
      ...REQUIRED,
      INBOUND_EMAIL_DOMAIN: "in.example.com",
      AI_GATEWAY_ID: "teak",
    });
  });

  test.each([
    [{}, "FILES_BASE"],
    [
      { ...REQUIRED, TYPO_KEY: "x" },
      "Unknown keys in self-host/.env: TYPO_KEY",
    ],
    [{ ...REQUIRED, FILES_BASE: "http://files.example.com" }, "FILES_BASE"],
    [{ ...REQUIRED, API_PUBLIC_HOST: "example.com" }, "WORKOS_AUTHKIT_DOMAIN"],
    [
      {
        ...REQUIRED,
        API_PUBLIC_HOST: "https://example.com",
        WORKOS_AUTHKIT_DOMAIN: "https://a.authkit.app",
      },
      "API_PUBLIC_HOST",
    ],
    [
      { ...REQUIRED, WORKOS_AUTHKIT_DOMAIN: "https://a.authkit.app" },
      "only with API_PUBLIC_HOST",
    ],
    [
      { ...REQUIRED, INBOUND_EMAIL_DOMAIN: "save@in.example.com" },
      "INBOUND_EMAIL_DOMAIN",
    ],
  ])("rejects %o", (values, message) => {
    expect(() => Result.getOrThrow(planSelfHostDeploy(values))).toThrow(
      message
    );
  });
});

test("the edge proxy routes match the production config's", () => {
  const production = Bun.JSONC.parse(
    readFileSync(join(SELF_HOST_DIR, "../wrangler.jsonc"), "utf8")
  ) as { routes: { pattern: string; custom_domain?: boolean }[] };
  expect(
    production.routes
      .filter((route) => !route.custom_domain)
      .map((route) => route.pattern.replace(/^teakvault\.com/, ""))
  ).toEqual([...API_ROUTE_PATHS]);
});
