import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { outboxFlush } from "../../../backend/background/dispatch";
import {
  backgroundFor,
  fakeCore,
  portCall,
} from "../../../backend/test/fakeCore";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../../backend/test/vaultScenario";
import {
  asUser,
  documents,
  testSession,
  writeV1,
} from "../../../backend/test/writeCalls";
import * as vault from "../../../backend/vault/schema";
import { vaultRows } from "../../../backend/vault/vaultSql";
import { failureText } from "../../../test/effects";
import { cleanupExpiredExports, exportArtifactObjectKeys } from "./jobs";

const DAY = 24 * 60 * 60 * 1000;
let world: Scenario;
const core = fakeCore(() => world);

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      world.env = core.env();
      core.calls.length = 0;
      core.answers = {};
      yield* world.put("users", [userDoc()]);
    })
  )
);

const call = (name: string, args: Record<string, unknown>) =>
  portCall(world, core, name, args);

const jobs = () => documents(world, vault.exportJobs);
const outbox = () => documents(world, vault.workflowDispatches);

const start = Effect.fnUntraced(function* () {
  const started = yield* asUser(world, "startExport");
  expect(started.status).toBe(202);
  return started.body;
});

describe("the export Workflow's calls", () => {
  it.live(
    "a canceled export stops, and an artifact it finished is deleted",
    () =>
      Effect.gen(function* () {
        yield* start();
        const jobId = jobs()[0]?._id as string;
        const canceled = yield* asUser(world, "cancelExport", {
          params: { exportId: jobId },
        });
        expect(canceled.body).toEqual({ canceled: true });
        expect(jobs()[0]).toMatchObject({
          status: "canceled",
          failureClass: "canceled",
          cancelRequested: true,
        });
        expect(yield* call("isCancelRequested", { jobId })).toBe(true);
        expect(yield* call("markExportRunning", { jobId })).toEqual({
          canceled: true,
        });
        yield* call("completeExport", {
          jobId,
          artifactKey: "exports/abc/late.zip",
          artifactBytes: 1,
          cardCount: 0,
          filesIncluded: 0,
          filesOmitted: 0,
        });
        expect(jobs()[0]?.status).toBe("canceled");
        expect(
          outbox()
            .filter((row) => row.kind === "deleteObjects")
            .flatMap((row) => row.keys)
        ).toEqual(exportArtifactObjectKeys("exports/abc/late.zip"));
        expect(
          (yield* asUser(world, "cancelExport", {
            params: { exportId: jobId },
          })).body
        ).toEqual({ canceled: false });
        const missing = yield* asUser(world, "cancelExport", {
          params: { exportId: "k0000000000000000000000000000zzz" },
        });
        expect(missing.status).toBe(500);
      })
  );

  it.live("a run that died fails its export; failExport ends it as told", () =>
    Effect.gen(function* () {
      yield* start();
      const jobId = jobs()[0]?._id as string;
      yield* outboxFlush(backgroundFor(world, core));
      yield* call("completeDispatch", {
        instanceId: `export-${jobId}`,
        status: "errored",
        error: "boom",
      });
      expect(jobs()[0]).toMatchObject({
        status: "failed",
        failureClass: "unknown",
      });

      yield* world.put("exportJobs", [
        doc("exportJobs", {
          status: "running",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      ]);
      const running = jobs().find((job) => job.status === "running");
      yield* call("failExport", {
        jobId: running?._id,
        failureClass: "cap_exceeded",
      });
      expect(
        documents(world, vault.exportJobs).find(
          (job) => job._id === running?._id
        )
      ).toMatchObject({ status: "failed", failureClass: "cap_exceeded" });
    })
  );
});

describe("POST /v1/exports", () => {
  it.live("202, then 409 while it runs, then 429 within the week", () =>
    Effect.gen(function* () {
      const started = yield* writeV1(world, "startExport");
      expect(started.status).toBe(202);
      const jobId = jobs()[0]?._id;
      expect(started.body).toEqual({
        job: {
          id: jobId,
          status: "pending",
          isProcessing: true,
          stage: null,
          processedCount: null,
          cardCount: null,
          filesIncluded: null,
          filesOmitted: null,
          sizeBytes: null,
          failureClass: null,
          createdAt: expect.any(Number),
          updatedAt: expect.any(Number),
          completedAt: null,
          expiresAt: null,
          downloadUrl: null,
        },
      });
      const running = yield* writeV1(world, "startExport");
      expect(running.status).toBe(409);
      expect(running.body).toEqual({
        code: "CONFLICT",
        error: "An export is already running",
        job: started.body.job,
      });

      yield* call("completeExport", {
        jobId,
        artifactKey: "exports/abc/done.zip",
        artifactBytes: 1,
        cardCount: 0,
        filesIncluded: 0,
        filesOmitted: 0,
      });
      const limited = yield* writeV1(world, "startExport");
      expect(limited.status).toBe(429);
      expect(limited.body).toEqual({
        code: "RATE_LIMITED",
        error: "You can start one export every 7 days",
        retryAt: expect.any(Number),
      });
      expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(
        7 * 24 * 60 * 60 - 60
      );
    })
  );
});

describe("the weekly expiry", () => {
  const readyJob = (key: string | undefined, expiresAt: number) =>
    doc("exportJobs", {
      status: "ready",
      createdAt: 1,
      updatedAt: 1,
      expiresAt,
      ...(key ? { artifactKey: key } : {}),
    });

  it.live("deletes an expired artifact's files, then expires the job", () =>
    Effect.gen(function* () {
      yield* world.put("exportJobs", [
        readyJob("exports/abc/old.zip", Date.now() - 1000),
        readyJob("exports/abc/fresh.zip", Date.now() + DAY),
      ]);
      core.answers["delete-objects"] = ({ keys }: { keys: string[] }) => ({
        deleted: keys.length,
      });
      expect(yield* cleanupExpiredExports(backgroundFor(world, core))).toBe(1);
      expect(core.calls).toEqual([
        {
          op: "delete-objects",
          params: { keys: exportArtifactObjectKeys("exports/abc/old.zip") },
        },
      ]);
      const expired = jobs().find((job) => job.status === "expired");
      expect(expired).toBeDefined();
      expect(expired).not.toHaveProperty("artifactKey");
      expect(jobs().filter((job) => job.status === "ready")).toHaveLength(1);
    })
  );

  it.live(
    "keeps a job whose files couldn't be deleted, and fails the sweep",
    () =>
      Effect.gen(function* () {
        yield* world.put("exportJobs", [
          readyJob("exports/abc/old.zip", Date.now() - 1000),
        ]);
        core.answers["delete-objects"] = { fail: "INTERNAL" };
        expect(
          yield* failureText(cleanupExpiredExports(backgroundFor(world, core)))
        ).toContain("export_artifact_delete_failed:1");
        expect(
          yield* vaultRows(
            world.writeStores.vault
              .sql`SELECT status FROM export_jobs WHERE status = 'ready'`
          )
        ).toHaveLength(1);
      })
  );
});

describe("/v1 exports for a Teak app", () => {
  it.live("cancel an export, which then has nothing to download", () =>
    Effect.gen(function* () {
      const session = testSession(TEAK_USER);
      yield* start();
      const exportId = jobs()[0]?._id as string;
      const canceled = yield* writeV1(world, "cancelExport", {
        session,
        params: { exportId },
      });
      expect(canceled.body).toEqual({ canceled: true });
      expect(jobs()[0]?.status).toBe("canceled");
      const download = yield* writeV1(world, "getExportDownloadUrl", {
        session,
        params: { exportId },
      });
      expect(download.status).toBe(404);
      expect(download.body.code).toBe("NOT_FOUND");
    })
  );
});
