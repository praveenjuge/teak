import { describe, expect, test } from "bun:test";
import {
  buildExceptionProperties,
  parseStackFrames,
  posthogProjectId,
} from "../../telemetry/posthog";

describe("PostHog exception events", () => {
  test("parses V8 and JavaScriptCore stacks with the crashing frame last", () => {
    const v8 = parseStackFrames(
      [
        "Error: boom",
        "    at save (https://app.teakvault.com/_next/static/chunks/app.js:10:5)",
        "    at https://app.teakvault.com/_next/static/chunks/main.js:2:1",
        "    at load (/var/task/node_modules/lib/index.js:1:1)",
      ].join("\n"),
      "web:javascript"
    );
    expect(v8.map((frame) => frame.function)).toEqual(["load", "?", "save"]);
    expect(v8[v8.length - 1]).toMatchObject({
      colno: 5,
      filename: "https://app.teakvault.com/_next/static/chunks/app.js",
      in_app: true,
      lineno: 10,
      platform: "web:javascript",
    });
    expect(v8[0]?.in_app).toBe(false);

    const jsc = parseStackFrames(
      "save@https://app.teakvault.com/app.js:3:7",
      "web:javascript"
    );
    expect(jsc).toHaveLength(1);
    expect(jsc[0]).toMatchObject({ colno: 7, function: "save", lineno: 3 });
  });

  test("parses hostile stack text in linear time", () => {
    const hostile = [
      `at ${"a (a".repeat(50_000)}`,
      `${"@a".repeat(50_000)}`,
      `${"\t".repeat(50_000)}at x`,
    ].join("\n");
    const startedAt = performance.now();
    expect(parseStackFrames(hostile, "web:javascript")).toEqual([]);
    expect(performance.now() - startedAt).toBeLessThan(200);
  });

  test("builds an exception list with causes and scrubbed messages", () => {
    const cause = new TypeError("fetch failed");
    const error = Object.assign(
      new Error("upload for owner@example.com failed"),
      { cause }
    );
    const properties = buildExceptionProperties(error, {
      handled: false,
      platform: "node:javascript",
      properties: { operation: "storage.upload" },
    });
    const list = properties.$exception_list as Record<string, unknown>[];

    expect(properties.operation).toBe("storage.upload");
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      mechanism: { handled: false, synthetic: false, type: "generic" },
      type: "Error",
    });
    expect(String(list[0]?.value)).not.toContain("owner@example.com");
    expect(list[1]).toMatchObject({
      mechanism: { type: "chained" },
      type: "TypeError",
      value: "fetch failed",
    });
  });

  test("captures thrown non-errors as synthetic exceptions", () => {
    const properties = buildExceptionProperties("plain failure", {
      platform: "web:javascript",
    });
    expect(properties.$exception_list).toEqual([
      {
        mechanism: { handled: true, synthetic: true, type: "generic" },
        type: "Error",
        value: "plain failure",
      },
    ]);
  });
});

describe("posthogProjectId", () => {
  test("uses the deployment's own project and falls back to Teak's", () => {
    expect(posthogProjectId(" 12345 ")).toBe("12345");
    expect(posthogProjectId(undefined)).toBe("660923");
    expect(posthogProjectId("  ")).toBe("660923");
  });
});
