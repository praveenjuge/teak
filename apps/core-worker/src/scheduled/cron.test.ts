import { describe, expect, test } from "bun:test";
import { CRONS } from "@teak/shared/cronSchedules";
import { FakeBucket } from "../test/testsupport";
import { type CronDeps, type CronEnv, handleScheduled } from "./cron";

const SCHEDULED_AT = Date.parse("2026-10-19T04:00:00Z");

const env = (overrides: Partial<CronEnv> = {}) =>
  ({
    BUCKET: new FakeBucket() as unknown as R2Bucket,
    FILES_SIGNING_SECRET: "test-files-signing-secret",
    ...overrides,
  }) as CronEnv;

const run = async (
  cron: string,
  deps: CronDeps = {},
  cronEnv: CronEnv = env()
) => {
  const swept: string[] = [];
  await handleScheduled(
    { cron, scheduledTime: SCHEDULED_AT },
    cronEnv,
    { waitUntil: () => undefined },
    {
      sweepStalePendingUploads: () => {
        swept.push(cron);
        return Promise.resolve({ complete: true, deleted: 0 });
      },
      ...deps,
    }
  );
  return swept;
};

describe("Cron Triggers", () => {
  test("the weekly trigger sweeps pending uploads once", async () => {
    expect(await run(CRONS.sweepStalePendingUploads.schedule)).toHaveLength(1);
  });

  test("a trigger no task is scheduled on runs nothing", async () => {
    expect(await run("7 7 7 7 *")).toEqual([]);
    expect(await run("45 * * * *")).toEqual([]);
  });

  test("a failed pending upload sweep doesn't fail the trigger", async () => {
    await expect(
      run(CRONS.sweepStalePendingUploads.schedule, {
        sweepStalePendingUploads: () =>
          Promise.reject(new Error("list failed")),
      })
    ).resolves.toEqual([]);
  });
});
