import { describe, expect, test } from "bun:test";
import {
  classifyDevStorage,
  credentialParityFinding,
  isBlockingFinding,
  isDevelopmentFilesOrigin,
  PRODUCTION_FILES_BASE,
  parseConvexEnvOutput,
} from "./check-cloudflare.ts";

const DEV_ORIGIN = "https://core-worker-dev.praveenjuge.workers.dev";
const shared = {
  prefix: "dev/",
  filesBase: PRODUCTION_FILES_BASE,
};
const isolated = {
  prefix: "dev/",
  filesBase: DEV_ORIGIN,
};

describe("classifyDevStorage", () => {
  test("accepts today's shared production routing as the current state", () => {
    expect(classifyDevStorage(shared)).toBe("shared");
  });

  test("accepts the dedicated development Worker and bucket as the target", () => {
    expect(classifyDevStorage(isolated)).toBe("isolated");
  });

  test.each([
    { prefix: undefined },
    { prefix: "" },
    { filesBase: undefined },
    { filesBase: "https://files.example.com" },
  ])("blocks a partial switch or unknown routing: %j", (change) => {
    expect(classifyDevStorage({ ...shared, ...change })).toBe("invalid");
  });

  test("isolated routing still requires the dev/ prefix", () => {
    expect(classifyDevStorage({ ...isolated, prefix: undefined })).toBe(
      "invalid"
    );
  });
});

describe("isDevelopmentFilesOrigin", () => {
  test.each([
    `${DEV_ORIGIN}/`,
    `${DEV_ORIGIN}/path`,
    `${DEV_ORIGIN}?x=1`,
    `${DEV_ORIGIN}:8443`,
    "http://core-worker-dev.praveenjuge.workers.dev",
    "https://user:pass@core-worker-dev.praveenjuge.workers.dev",
    "https://core-worker-dev.praveenjuge.workers.dev.evil.test",
    "https://other.teak.workers.dev",
    "https://core-worker-dev.other-account.workers.dev",
    "https://other.praveenjuge.workers.dev",
    PRODUCTION_FILES_BASE,
    "not a url",
    undefined,
  ])("rejects %s", (value) => {
    expect(isDevelopmentFilesOrigin(value)).toBe(false);
  });
});

describe("credentialParityFinding", () => {
  test.each(["FILES_SIGNING_SECRET"])(
    "shared routing requires the same %s and isolated routing forbids it",
    (name) => {
      expect(isBlockingFinding("same")).toBe(false);
      const sharedSame = credentialParityFinding(name, "shared", true);
      expect(isBlockingFinding(sharedSame.status, sharedSame)).toBe(false);
      const sharedDiff = credentialParityFinding(name, "shared", false);
      expect(isBlockingFinding(sharedDiff.status, sharedDiff)).toBe(true);
      const isolatedSame = credentialParityFinding(name, "isolated", true);
      expect(isBlockingFinding(isolatedSame.status, isolatedSame)).toBe(true);
      const isolatedDiff = credentialParityFinding(name, "isolated", false);
      expect(isBlockingFinding(isolatedDiff.status, isolatedDiff)).toBe(false);
    }
  );

  test.each(["SHARED_NON_CREDENTIAL_SETTING"])(
    "%s must match production in both states",
    (name) => {
      for (const state of ["shared", "isolated"] as const) {
        const same = credentialParityFinding(name, state, true);
        const different = credentialParityFinding(name, state, false);
        expect(isBlockingFinding(same.status, same)).toBe(false);
        expect(isBlockingFinding(different.status, different)).toBe(true);
      }
    }
  );

  test("unknown dev routing keeps the shared expectations", () => {
    const finding = credentialParityFinding(
      "FILES_SIGNING_SECRET",
      null,
      false
    );
    expect(isBlockingFinding(finding.status, finding)).toBe(true);
  });
});

describe("parseConvexEnvOutput", () => {
  test("reads a normal newline-terminated Convex value", () => {
    expect(parseConvexEnvOutput("secret-value\n", "", 0)).toEqual({
      status: "found",
      value: "secret-value",
    });
  });

  test("recognizes a missing deployment variable", () => {
    expect(
      parseConvexEnvOutput(
        "",
        'Environment variable "R2_KEY_PREFIX" not found (on prod deployment)',
        0
      )
    ).toEqual({ status: "missing" });
  });

  test("does not misreport CLI failures as missing variables", () => {
    expect(parseConvexEnvOutput("", "No CONVEX_DEPLOYMENT set", 1)).toEqual({
      status: "unavailable",
      reason: "command_failed",
    });
  });

  test("keeps missing status when Convex exits non-zero", () => {
    expect(
      parseConvexEnvOutput(
        "",
        'Environment variable "R2_KEY_PREFIX" not found (on prod deployment)',
        1
      )
    ).toEqual({ status: "missing" });
  });
});
