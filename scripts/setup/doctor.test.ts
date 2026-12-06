import { afterEach, describe, expect, test } from "bun:test";
import {
  checkConvexIsolation,
  evaluateWorkosPresence,
  findMissingKeys,
} from "./doctor.ts";

describe("findMissingKeys", () => {
  test("reports keys absent from dotenv content", () => {
    const content = "# comment\nVITE_PUBLIC_CONVEX_URL=http://x\n";
    expect(
      findMissingKeys(content, [
        "VITE_PUBLIC_CONVEX_URL",
        "VITE_PUBLIC_CONVEX_SITE_URL",
      ])
    ).toEqual(["VITE_PUBLIC_CONVEX_SITE_URL"]);
  });

  test("flags empty and quoted-empty values as missing", () => {
    const content = "A=\nB=''\nC=\"value\"\n";
    expect(findMissingKeys(content, ["A", "B", "C"])).toEqual(["A", "B"]);
  });
});

describe("evaluateWorkosPresence", () => {
  const presence = (clientId: string, apiKey: string) =>
    new Map([
      ["WORKOS_CLIENT_ID", clientId as "found" | "missing" | "unavailable"],
      ["WORKOS_API_KEY", apiKey as "found" | "missing" | "unavailable"],
    ]);

  test("fails naming the missing credential with an owner remediation", () => {
    const check = evaluateWorkosPresence(presence("found", "missing"));
    expect(check.ok).toBe(false);
    expect(check.detail).toContain("WORKOS_API_KEY");
    expect(check.detail).not.toContain("WORKOS_CLIENT_ID");
    expect(check.remediation?.join(" ")).toContain("dev deployment");
  });

  test("warns when the deployment is unreachable", () => {
    const check = evaluateWorkosPresence(presence("unavailable", "found"));
    expect(check.ok).toBe(true);
    expect(check.severity).toBe("warn");
  });
});

describe("checkConvexIsolation", () => {
  const saved = {
    CONVEX_DEPLOY_KEY: process.env.CONVEX_DEPLOY_KEY,
    CONVEX_DEPLOYMENT: process.env.CONVEX_DEPLOYMENT,
  };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  test("refuses a deploy key for anything but the shared dev deployment", () => {
    process.env.CONVEX_DEPLOY_KEY = "prod:teak-prod|eyJ0b2tlbiI6MX0=";
    const check = checkConvexIsolation();
    expect(check.ok).toBe(false);
    expect(check.detail).toContain("production");
    expect(JSON.stringify(check)).not.toContain("eyJ0b2tlbiI6MX0=");
  });
});
