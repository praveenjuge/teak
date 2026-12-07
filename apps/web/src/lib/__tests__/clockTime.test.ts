import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatDuration } from "@/components/cards/cardDisplay";
import { formatClockTime } from "../clockTime";

describe("clock time", () => {
  test.each([
    [0, "0:00"],
    [5, "0:05"],
    [84.7, "1:24"],
    [605, "10:05"],
    [4500, "1:15:00"],
    [3725, "1:02:05"],
  ])("reads %s seconds as %s", (seconds, label) => {
    expect(formatClockTime(seconds)).toBe(label);
  });

  test("reads an unknown length as 0:00", () => {
    expect(formatClockTime(Number.NaN)).toBe("0:00");
    expect(formatClockTime(Number.POSITIVE_INFINITY)).toBe("0:00");
    expect(formatClockTime(-3)).toBe("0:00");
  });

  test("a recording's card and its player give the same length", () => {
    for (const seconds of [84.7, 4500, 4500.6]) {
      expect(formatDuration(seconds)).toBe(formatClockTime(seconds));
    }
  });
});

// Apple's and Android's CardSheet.formatDuration run these rows too.
const { durations } = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../../../packages/shared/__tests__/fixtures/fileFacts.json"
    ),
    "utf8"
  )
) as { durations: { seconds: number; text: string }[] };

describe("fileFacts.json durations", () => {
  test.each(durations)("$seconds seconds", ({ seconds, text }) => {
    expect(formatClockTime(seconds)).toBe(text);
  });
});
