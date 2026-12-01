import { describe, expect, test } from "bun:test";
import { CRONS } from "../../cronSchedules";
import { monitored } from "../../telemetry/crons";

const JOB = CRONS.workflowDispatchWatchdog.name;

describe("cron monitoring", () => {
  test("returns null when the job finishes", async () => {
    expect(await monitored(JOB, async () => null)).toBeNull();
  });

  test("rethrows a failed job's error", async () => {
    await expect(
      monitored(JOB, () =>
        Promise.reject(new Error("dispatch health unavailable"))
      )
    ).rejects.toThrow("dispatch health unavailable");
  });
});
