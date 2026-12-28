import { describe, expect, test } from "bun:test";
import { expandEnvReferences, validateWebEnvContent } from "./validate-env.ts";

const apiInputs = "VITE_PUBLIC_API_URL=http://localhost:4104\n";
const webAuthInputs =
  "VITE_PUBLIC_WORKOS_REDIRECT_URI=http://localhost:3142/app/callback\nWORKOS_COOKIE_PASSWORD=test-session-password-for-fixtures-only\n";
const credentials =
  "WORKOS_CLIENT_ID=client_dev123\nWORKOS_API_KEY=sk_test_fixture\n";
const authInputs = webAuthInputs + credentials;

describe("validateWebEnvContent", () => {
  test("empty when the API URL and WorkOS inputs are present and valid", () => {
    expect(validateWebEnvContent(apiInputs + authInputs, {})).toEqual([]);
  });

  test("reports missing keys with a hint", () => {
    const issues = validateWebEnvContent(authInputs, {});
    expect(issues).toHaveLength(1);
    expect(issues[0]?.key).toBe("VITE_PUBLIC_API_URL");
    expect(issues[0]?.problem).toBe("missing");
    expect(issues[0]?.hint).toContain("bun run dev");
  });

  test("flags non-URL values", () => {
    const issues = validateWebEnvContent(
      `VITE_PUBLIC_API_URL=not-a-url\n${authInputs}`,
      {}
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.problem).toBe("invalid-url");
  });

  test("expands $VARIABLE references before URL validation", () => {
    const content = [
      "API_ORIGIN=http://localhost:4104",
      // eslint-disable-next-line no-template-curly-in-string -- intentional dotenv fixture, not a template
      "VITE_PUBLIC_API_URL=${API_ORIGIN}",
      authInputs,
    ].join("\n");
    expect(validateWebEnvContent(content, {})).toEqual([]);
  });

  test("expandEnvReferences keeps escaped dollars literal", () => {
    expect(expandEnvReferences("a/\\$b", () => "X")).toBe("a/$b");
  });
});

describe("AuthKit readiness", () => {
  test("names the missing WorkOS client with a hint, and needs no API key", () => {
    const issues = validateWebEnvContent(apiInputs + webAuthInputs, {});
    expect(issues.map((issue) => [issue.key, issue.problem])).toEqual([
      ["WORKOS_CLIENT_ID", "missing"],
    ]);
    expect(issues[0]?.hint).toContain("WorkOS");
  });

  test("accepts credentials exported in the shell", () => {
    expect(
      validateWebEnvContent(apiInputs + webAuthInputs, {
        WORKOS_CLIENT_ID: "client_dev123",
      })
    ).toEqual([]);
  });

  test("rejects a short cookie password and never prints credential values", () => {
    const issues = validateWebEnvContent(
      `${apiInputs}VITE_PUBLIC_WORKOS_REDIRECT_URI=http://localhost:3142/app/callback\nWORKOS_CLIENT_ID=client_dev123\nWORKOS_COOKIE_PASSWORD=private-test-value\n`,
      {}
    );
    expect(issues.map((issue) => issue.problem)).toEqual([
      "invalid-auth-config",
    ]);
    expect(JSON.stringify(issues)).not.toContain("private-test-value");
  });
});
