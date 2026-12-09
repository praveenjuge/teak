import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { flushOutbox } from "../../../backend/background/dispatch";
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
  documents,
  testSession,
  writeApp,
  writeV1,
} from "../../../backend/test/writeCalls";
import * as vault from "../../../backend/vault/schema";
import { cleanupExpiredExports, exportArtifactObjectKeys } from "./jobs";

// A data export in the backend (`dataExport.ts`, `export/workflowRun.ts`):
// canceling it, a dead run, `/v1`'s one-at-a-time and weekly limits, and the
// weekly expiry. The e2e suite runs an export from start to a downloaded ZIP.

const DAY = 24 * 60 * 60 * 1000;
let world: Scenario;
const core = fakeCore(() => world);

beforeEach(async () => {
  world = await scenario();
  world.env = core.env();
  core.calls.length = 0;
  core.answers = {};
  await world.put("users", [userDoc()]);
});

const call = (name: string, args: Record<string, unknown>) =>
  portCall(world, core, name, args);

const jobs = () => documents(world, vault.exportJobs);
const outbox = () => documents(world, vault.workflowDispatches);

const start = async () => {
  const started = await writeApp(world, "dataExport:startExport", {});
  expect(started.status).toBe(200);
  return started.body;
};

describe("the export Workflow's calls", () => {
  test("a canceled export stops, and an artifact it finished is deleted", async () => {
    await start();
    const jobId = jobs()[0]?._id as string;
    const canceled = await writeApp(world, "dataExport:cancelExport", {
      jobId,
    });
    expect(canceled.body).toEqual({ canceled: true });
    expect(jobs()[0]).toMatchObject({
      status: "canceled",
      failureClass: "canceled",
      cancelRequested: true,
    });
    expect(await call("isCancelRequested", { jobId })).toBe(true);
    expect(await call("markExportRunning", { jobId })).toEqual({
      canceled: true,
    });
    await call("completeExport", {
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
      (await writeApp(world, "dataExport:cancelExport", { jobId })).body
    ).toEqual({ canceled: false });
    // Another account's job (or none) is not found.
    const missing = await writeApp(world, "dataExport:cancelExport", {
      jobId: "k0000000000000000000000000000zzz",
    });
    expect(missing.status).toBe(500);
  });

  test("a run that died fails its export; failExport ends it as told", async () => {
    await start();
    const jobId = jobs()[0]?._id as string;
    await flushOutbox(backgroundFor(world, core));
    await call("completeDispatch", {
      instanceId: `export-${jobId}`,
      status: "errored",
      error: "boom",
    });
    expect(jobs()[0]).toMatchObject({
      status: "failed",
      failureClass: "unknown",
    });

    await world.put("exportJobs", [
      doc("exportJobs", {
        status: "running",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    ]);
    const running = jobs().find((job) => job.status === "running");
    await call("failExport", {
      jobId: running?._id,
      failureClass: "cap_exceeded",
    });
    expect(
      documents(world, vault.exportJobs).find((job) => job._id === running?._id)
    ).toMatchObject({ status: "failed", failureClass: "cap_exceeded" });
  });
});

describe("POST /v1/exports", () => {
  test("202, then 409 while it runs, then 429 within the week", async () => {
    const started = await writeV1(world, "startExport");
    expect(started.status).toBe(202);
    const jobId = jobs()[0]?._id;
    expect(started.body).toEqual({
      job: {
        id: jobId,
        status: "pending",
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
    const running = await writeV1(world, "startExport");
    expect(running.status).toBe(409);
    expect(running.body).toEqual({
      code: "CONFLICT",
      error: "An export is already running",
      job: started.body.job,
    });

    await call("completeExport", {
      jobId,
      artifactKey: "exports/abc/done.zip",
      artifactBytes: 1,
      cardCount: 0,
      filesIncluded: 0,
      filesOmitted: 0,
    });
    const limited = await writeV1(world, "startExport");
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual({
      code: "RATE_LIMITED",
      error: "You can start one export every 7 days",
      retryAt: expect.any(Number),
    });
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(
      7 * 24 * 60 * 60 - 60
    );
  });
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

  test("deletes an expired artifact's files, then expires the job", async () => {
    await world.put("exportJobs", [
      readyJob("exports/abc/old.zip", Date.now() - 1000),
      readyJob("exports/abc/fresh.zip", Date.now() + DAY),
    ]);
    core.answers["delete-objects"] = ({ keys }: { keys: string[] }) => ({
      deleted: keys.length,
    });
    expect(await cleanupExpiredExports(backgroundFor(world, core))).toBe(1);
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
  });

  test("keeps a job whose files couldn't be deleted, and fails the sweep", async () => {
    await world.put("exportJobs", [
      readyJob("exports/abc/old.zip", Date.now() - 1000),
    ]);
    core.answers["delete-objects"] = { fail: "INTERNAL" };
    await expect(
      cleanupExpiredExports(backgroundFor(world, core))
    ).rejects.toThrow("export_artifact_delete_failed:1");
    expect(
      world.writeStores.vault
        .select({ status: vault.exportJobs.status })
        .from(vault.exportJobs)
        .where(eq(vault.exportJobs.status, "ready"))
        .all()
    ).toHaveLength(1);
  });
});

describe("/v1 exports for a Teak app", () => {
  test("cancel an export, which then has nothing to download", async () => {
    const session = testSession(TEAK_USER);
    await start();
    const exportId = jobs()[0]?._id as string;
    const canceled = await writeV1(world, "cancelExport", {
      session,
      params: { exportId },
    });
    expect(canceled.body).toEqual({ canceled: true });
    expect(jobs()[0]?.status).toBe("canceled");
    const download = await writeV1(world, "getExportDownloadUrl", {
      session,
      params: { exportId },
    });
    expect(download.status).toBe(404);
    expect(download.body.code).toBe("NOT_FOUND");
  });
});
