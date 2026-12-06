import { describe, expect, test } from "bun:test";
import { missingEntries } from "./env-contract-report.ts";
import { spec } from "./env-contract-types.ts";

describe("env-contract-report", () => {
  test("missing entries list absent required names with reasons", () => {
    const alias = spec("VITE_PUBLIC_WORKOS_REDIRECT_URI", {
      owners: ["@teak/web"],
      targets: ["web"],
      profiles: ["local"],
      secret: false,
      validation: "url",
      providers: ["dotenv-local"],
      required: true,
      requiredIn: ["local"],
      derivedFrom: "SITE_URL",
    });
    const manual = spec("SITE_URL", {
      owners: ["@teak/core-worker"],
      targets: ["core-worker"],
      profiles: ["local"],
      secret: false,
      validation: "url",
      providers: ["wrangler-var"],
      required: true,
      requiredIn: ["local"],
    });
    const missing = missingEntries("web", "local", new Set(), [alias, manual]);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.name).toBe("VITE_PUBLIC_WORKOS_REDIRECT_URI");
    expect(missing[0]?.reason).toContain("SITE_URL");
    expect(missing[0]?.example).toContain("VITE_PUBLIC_WORKOS_REDIRECT_URI=");
    expect(
      missingEntries(
        "web",
        "local",
        new Set(["VITE_PUBLIC_WORKOS_REDIRECT_URI"]),
        [alias, manual]
      )
    ).toHaveLength(0);
  });
});
