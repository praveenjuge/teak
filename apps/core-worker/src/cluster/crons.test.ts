import { describe, expect, test } from "bun:test";
import { Cron } from "effect";
import {
  CRON_JOBS,
  cronOf,
  dueVaultSweeps,
  VAULT_SWEEP_SCHEDULE,
} from "../backend/background/sweeps";
import { CLUSTER_CRONS } from "./crons";

describe("ClusterCrons", () => {
  test("every job has its own name, and the Cron Trigger wakes each", () => {
    expect(new Set(CLUSTER_CRONS).size).toBe(CLUSTER_CRONS.length);
    for (const job of CRON_JOBS) {
      expect(CLUSTER_CRONS).toContain(job.name);
    }
    expect(CLUSTER_CRONS).toContain("idempotency-cleanup");
  });

  test("every per-account task runs on one of the sweep's ticks", () => {
    const sweep = CRON_JOBS.find((job) => job.name === "vault-sweep");
    expect(sweep).toBeDefined();
    const from = new Date(Date.UTC(2026, 11, 7));
    for (const due of Object.values(VAULT_SWEEP_SCHEDULE)) {
      const next = Cron.next(cronOf(due.cron), from);
      expect(Cron.match(cronOf(sweep?.schedule.cron ?? ""), next)).toBe(true);
      expect(dueVaultSweeps(next.getTime()).length).toBeGreaterThan(0);
    }
  });

  test("schedules are UTC crons on the quarter-hour", () => {
    for (const job of CRON_JOBS) {
      const next = Cron.next(
        cronOf(job.schedule.cron),
        new Date(Date.UTC(2026, 11, 7))
      );
      expect(next.getUTCMinutes() % 15).toBe(0);
    }
    expect(
      Cron.match(cronOf("0 1 * * 1"), new Date(Date.UTC(2026, 11, 7, 1, 0)))
    ).toBe(true);
  });
});
