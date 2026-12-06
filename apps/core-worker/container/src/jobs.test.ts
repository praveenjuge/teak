import { expect, test } from "bun:test";
import { toolFailure } from "./errors";
import { exceedsFrameLimits } from "./jobs/video";

test("refuses frames over 40 megapixels or 8192 a side", () => {
  expect(exceedsFrameLimits(7680, 4320)).toBe(false);
  expect(exceedsFrameLimits(8192, 4096)).toBe(false);
  expect(exceedsFrameLimits(8193, 100)).toBe(true);
  expect(exceedsFrameLimits(100, 8193)).toBe(true);
  expect(exceedsFrameLimits(8000, 5001)).toBe(true);
});

test("a failed tool is a 415 that names the input, not its path", () => {
  const error = toolFailure(
    {
      timedOut: false,
      stderr:
        "noise\nfile:/work/0a1b/input: Invalid data found when processing input\n",
    },
    "Could not read the media"
  );
  expect(error).toMatchObject({ code: "unsupported", status: 415 });
  expect(error.message).toBe(
    "Could not read the media: input: Invalid data found when processing input"
  );
});
