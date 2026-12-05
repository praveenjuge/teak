import { beforeEach, describe, expect, test } from "bun:test";
import { sha256Hex } from "@teak/files-protocol";
import { eq } from "drizzle-orm";
import { backgroundFor, fakeCore, gatewayCall } from "../../test/fakeCore";
import { callApp } from "../../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, writeApp, writeV1 } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { flushOutbox } from "../dispatch";
import { cleanupExpiredExports, exportArtifactObjectKeys } from "./jobs";

// A data export on teak-api (`dataExport.ts`, `export/workflowRun.ts`):
// starting and canceling it as the apps and `/v1` do, the export Workflow's
// gateway calls from start to finish, a dead run, and the weekly expiry.

const DAY = 24 * 60 * 60 * 1000;
let world: Scenario;
const core = fakeCore(() => world);

beforeEach(async () => {
  world = await scenario();
  world.env = core.env();
  core.calls.length = 0;
  core.dispatched.length = 0;
  core.answers = {};
  await world.put("users", [userDoc()]);
});

const call = (
  kind: "mutation" | "query",
  name: string,
  args: Record<string, unknown>
) => gatewayCall(world, core, kind, name, args);

const jobs = () => documents(world, vault.exportJobs);
const outbox = () => documents(world, vault.workflowDispatches);

const start = async () => {
  const started = await writeApp(world, "dataExport:startExport", {});
  expect(started.status).toBe(200);
  return started.body;
};

/** Cards to export: newest first by `createdAt`. */
const seedCards = async () => {
  const cards = [
    doc("cards", {
      userId: TEAK_USER,
      type: "text",
      content: "oldest note",
      createdAt: 1000,
      updatedAt: 1000,
      fileKey: "ignored-for-text",
    }),
    doc("cards", {
      userId: TEAK_USER,
      type: "image",
      content: "",
      createdAt: 2000,
      updatedAt: 2000,
      fileKey: "users/x/cards/c/file/photo.png",
      fileMetadata: { fileName: "photo.png", fileSize: 300 },
    }),
    doc("cards", {
      userId: TEAK_USER,
      type: "link",
      content: "trashed",
      url: "https://example.com/gone",
      createdAt: 3000,
      updatedAt: 3000,
      isDeleted: true,
      deletedAt: 3500,
    }),
    doc("cards", {
      userId: TEAK_USER,
      type: "link",
      content: "a page",
      url: "https://example.com/page",
      createdAt: 4000,
      updatedAt: 4000,
      hasHighlights: true,
    }),
  ];
  await world.put("cards", cards);
  const [, image, , link] = cards;
  await world.put("highlights", [
    doc("highlights", {
      userId: TEAK_USER,
      cardId: link._id,
      quote: "second",
      createdAt: 20,
      updatedAt: 20,
      unanchored: true,
    }),
    doc("highlights", {
      userId: TEAK_USER,
      cardId: link._id,
      quote: "first",
      note: "why",
      start: 0,
      end: 5,
      createdAt: 10,
      updatedAt: 10,
    }),
  ]);
  await world.put("folders", [
    doc("folders", {
      userId: TEAK_USER,
      name: "Reading",
      nameKey: "reading",
      createdAt: 1,
      updatedAt: 1,
    }),
  ]);
  return { cards, image, link };
};

describe("starting an export", () => {
  test("queues the export Workflow, as Convex's startExport does", async () => {
    const started = await start();
    const [job] = jobs();
    expect(started).toEqual({
      started: true,
      job: {
        id: job?._id,
        status: "pending",
        createdAt: job?.createdAt,
        updatedAt: job?.createdAt,
        downloadAvailable: false,
      },
    });
    expect(job).toMatchObject({
      userId: TEAK_USER,
      status: "pending",
      cancelRequested: false,
      workflowId: `export-${job?._id}`,
    });
    expect(outbox()).toEqual([
      expect.objectContaining({
        instanceId: `export-${job?._id}`,
        key: `export:${job?._id}`,
        kind: "export",
        params: { jobId: job?._id, userId: TEAK_USER },
        state: "pending",
      }),
    ]);

    const again = await start();
    expect(again).toEqual({
      started: false,
      reason: "already_active",
      job: started.job,
    });
    expect(jobs()).toHaveLength(1);
  });

  test("the outbox hands the run to the Core Worker", async () => {
    await start();
    const [job] = jobs();
    await flushOutbox(backgroundFor(world, core));
    expect(core.dispatched).toEqual([
      {
        id: `export-${job?._id}`,
        params: { jobId: job?._id, userId: TEAK_USER },
        type: "workflow",
        workflow: "export",
      },
    ]);
    expect(outbox()[0]?.state).toBe("sent");
  });

  test("refuses a signed-out caller", async () => {
    const answer = await writeApp(
      world,
      "dataExport:startExport",
      {},
      {
        teakUserId: null,
      }
    );
    expect(answer.status).toBe(401);
    expect(answer.body.code).toBe("UNAUTHENTICATED");
    expect(jobs()).toEqual([]);
  });
});

describe("the export Workflow's calls", () => {
  test("snapshot, read, archive and complete: the export is ready for a week", async () => {
    const { cards, image, link } = await seedCards();
    await start();
    const [job] = jobs();
    const jobId = job?._id as string;

    const running = await call("mutation", "dataExport:markRunning", {
      jobId,
      workflowId: `export-${jobId}`,
    });
    const hash = (await sha256Hex(TEAK_USER)).slice(0, 16);
    const stamp = new Date().toISOString().slice(0, 10);
    expect(running).toEqual({
      canceled: false,
      artifactKey: `exports/${hash}/${jobId}-${stamp}.zip`,
    });
    expect(jobs()[0]).toMatchObject({ status: "running" });

    // Two cards a page, newest first; the trashed card counts for nothing.
    const first = await call("query", "dataExport:getExportSnapshotPage", {
      jobId,
      cursor: null,
      numItems: 2,
    });
    expect(first).toEqual({
      cursor: expect.any(String),
      isDone: false,
      cardIds: [link._id],
      addedBytes: 0,
    });
    const second = await call("query", "dataExport:getExportSnapshotPage", {
      jobId,
      cursor: first.cursor,
      numItems: 2,
    });
    expect(second).toEqual({
      cursor: null,
      isDone: true,
      cardIds: [image._id, cards[0]._id],
      addedBytes: 300,
    });

    const rows = await call("query", "dataExport:getExportCardsByIds", {
      jobId,
      cardIds: [link._id, image._id, cards[0]._id, cards[2]._id],
    });
    expect(rows.map((row: { _id: string }) => row._id)).toEqual([
      link._id,
      image._id,
      cards[0]._id,
    ]);
    expect(rows[0]).toMatchObject({ hasHighlights: true, type: "link" });
    expect(rows[1]).toMatchObject({
      fileKey: "users/x/cards/c/file/photo.png",
      fileMetadata: { fileName: "photo.png", fileSize: 300 },
    });
    expect(rows[2]).not.toHaveProperty("fileKey");

    const highlighted = await call("query", "dataExport:getExportHighlights", {
      jobId,
      cardIds: [link._id, image._id],
    });
    expect(highlighted).toEqual({
      cards: [
        {
          cardId: link._id,
          highlights: [
            { quote: "first", note: "why", createdAt: 10, anchored: true },
            { quote: "second", createdAt: 20, anchored: false },
          ],
        },
      ],
      read: 2,
    });
    expect(
      await call("query", "dataExport:getExportFolderNames", { jobId })
    ).toEqual([{ id: expect.any(String), name: "Reading" }]);

    await call("mutation", "dataExport:recordExportProgress", {
      jobId,
      processedCount: 3,
      stage: "archiving",
    });
    expect(jobs()[0]).toMatchObject({ processedCount: 3, stage: "archiving" });
    expect(await call("query", "dataExport:isCancelRequested", { jobId })).toBe(
      false
    );

    await call("mutation", "dataExport:completeExport", {
      jobId,
      artifactKey: running.artifactKey,
      artifactBytes: 1234,
      cardCount: 3,
      filesIncluded: 1,
      filesOmitted: 0,
    });
    const [ready] = jobs();
    expect(ready).toMatchObject({
      status: "ready",
      artifactKey: running.artifactKey,
      artifactBytes: 1234,
      cardCount: 3,
    });
    expect(ready?.expiresAt).toBe((ready?.completedAt as number) + 7 * DAY);
    expect(ready?.quotaCountedAt).toBe(ready?.completedAt);

    const latest = await callApp(world, "dataExport:getLatestExport");
    expect(latest.body).toMatchObject({
      canStartNew: false,
      job: { id: jobId, status: "ready", downloadAvailable: true },
    });
    const download = await writeApp(world, "dataExport:getExportDownloadUrl", {
      jobId,
    });
    expect(download.body).toEqual({
      url: expect.stringContaining(`/${running.artifactKey}?exp=`),
      expiresInSeconds: 900,
    });

    const blocked = await start();
    expect(blocked).toEqual({
      started: false,
      reason: "quota_exceeded",
      quotaResetMs: expect.any(Number),
    });
    expect(blocked.quotaResetMs).toBeGreaterThan(7 * DAY - 60_000);
  });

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
    expect(await call("query", "dataExport:isCancelRequested", { jobId })).toBe(
      true
    );
    expect(await call("mutation", "dataExport:markRunning", { jobId })).toEqual(
      { canceled: true }
    );
    await call("mutation", "dataExport:completeExport", {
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
    // Another account's job (or none) is not found, as Convex answers.
    const missing = await writeApp(world, "dataExport:cancelExport", {
      jobId: "k0000000000000000000000000000zzz",
    });
    expect(missing.status).toBe(500);
  });

  test("a run that died fails its export; failExport ends it as told", async () => {
    await start();
    const jobId = jobs()[0]?._id as string;
    await flushOutbox(backgroundFor(world, core));
    await call("mutation", "workflowDispatch:complete", {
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
        userId: TEAK_USER,
        status: "running",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    ]);
    const running = jobs().find((job) => job.status === "running");
    await call("mutation", "dataExport:failExport", {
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

    await call("mutation", "dataExport:completeExport", {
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
      userId: TEAK_USER,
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
    core.answers["delete-objects"] = { fail: "INTERNAL", status: 500 };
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
