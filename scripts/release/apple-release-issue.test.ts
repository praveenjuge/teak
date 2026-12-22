import { describe, expect, test } from "bun:test";
import { Result } from "effect";
import {
  exactIssue,
  failureBody,
  isLiveState,
  isMacReleaseDue,
  isStorefrontLive,
  issueTitle,
  sanitizeAscOutput,
} from "./apple-release-issue.ts";

describe("Apple release issue handling", () => {
  test("deduplicates only by the exact version title", () => {
    const issues = [
      { number: 1, title: "Apple release v1.0.6 follow-up" },
      { number: 2, title: "Apple release v1.0.60" },
      { number: 3, title: "Apple release v1.0.59" },
    ];
    expect(issueTitle("1.0.60")).toBe("Apple release v1.0.60");
    expect(exactIssue(issues, "1.0.60")?.number).toBe(2);
  });

  test("starts the Mac only once iOS is live and no Mac version exists", () => {
    expect(isMacReleaseDue("READY_FOR_DISTRIBUTION", "NOT_CREATED")).toBe(true);
    expect(isMacReleaseDue("ready_for_sale", " not_created ")).toBe(true);
    expect(isMacReleaseDue("WAITING_FOR_REVIEW", "NOT_CREATED")).toBe(false);
    expect(isMacReleaseDue("PENDING_DEVELOPER_RELEASE", "NOT_CREATED")).toBe(
      false
    );
    expect(
      isMacReleaseDue("READY_FOR_DISTRIBUTION", "WAITING_FOR_REVIEW")
    ).toBe(false);
    expect(
      isMacReleaseDue("READY_FOR_DISTRIBUTION", "PREPARE_FOR_SUBMISSION")
    ).toBe(false);
  });

  test("closes only after both platforms reach a live state", () => {
    expect(isLiveState("READY_FOR_DISTRIBUTION")).toBe(true);
    expect(isLiveState("READY_FOR_SALE")).toBe(true);
    expect(isLiveState("PROCESSING_FOR_DISTRIBUTION")).toBe(false);
    expect(isLiveState("WAITING_FOR_REVIEW")).toBe(false);
    expect(isLiveState("REJECTED")).toBe(false);
    expect(isStorefrontLive("READY_FOR_DISTRIBUTION", "1.0.61", "1.0.61")).toBe(
      true
    );
    expect(isStorefrontLive("READY_FOR_DISTRIBUTION", "1.0.60", "1.0.61")).toBe(
      false
    );
  });

  test("redacts credential-shaped asc output", () => {
    const output = sanitizeAscOutput(`state: REJECTED
token: abc123
-----BEGIN PRIVATE KEY-----
secret
-----END PRIVATE KEY-----`);
    expect(output).toContain("state: REJECTED");
    expect(output).not.toContain("abc123");
    expect(output).not.toContain("BEGIN PRIVATE KEY");
  });

  test("points the rerun at the workflow and platforms that failed", () => {
    const base = {
      version: "1.0.86",
      "app-id": "6756574989",
      "workflow-url": "https://github.com/praveenjuge/teak/actions/runs/1",
    };
    expect(
      Result.getOrThrow(failureBody({ ...base, platform: "IOS" }))
    ).toContain(
      "gh workflow run apple-release.yml --ref main -f version=1.0.86 -f dry_run=false"
    );
    expect(
      Result.getOrThrow(
        failureBody({
          ...base,
          platform: "MAC_OS",
          "workflow-file": "apple-release.yml",
          platforms: "macos",
        })
      )
    ).toContain(
      "gh workflow run apple-release.yml --ref main -f version=1.0.86 -f platforms=macos -f dry_run=false"
    );
    expect(() =>
      Result.getOrThrow(
        failureBody({ ...base, platform: "IOS", "workflow-file": "other.yml" })
      )
    ).toThrow("Unsupported release workflow");
    expect(() =>
      Result.getOrThrow(
        failureBody({ ...base, platform: "IOS", platforms: "ios;rm" })
      )
    ).toThrow("Unsupported platforms input");
  });
});
