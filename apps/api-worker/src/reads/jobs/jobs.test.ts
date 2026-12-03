import { beforeAll, describe, expect, test } from "bun:test";
import { callApp, callV1 } from "../../test/readCalls";
import {
  doc,
  OTHER_USER,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { exportDownloadUrl } from "./exports";

// Exports, imports, link checks, pasted links and the sample cards' setup.

const DAY = 24 * 60 * 60 * 1000;
let world: Scenario;

const now = Date.now();
const readyExportFields = {
  userId: TEAK_USER,
  status: "ready",
  artifactKey: `exports/${TEAK_USER}/archive.zip`,
  artifactBytes: 1234,
  cardCount: 3,
  createdAt: now - DAY,
  updatedAt: now - DAY,
  completedAt: now - DAY,
  quotaCountedAt: now - DAY,
  expiresAt: now + 6 * DAY,
};
const readyExport = doc("exportJobs", readyExportFields);
const importJob = doc("importJobs", {
  userId: TEAK_USER,
  mode: "teak",
  status: "completed",
  phase: "done",
  fileName: "cards.json",
  fileSize: 10,
  fileLastModified: 1,
  sourceKey: "imports/x",
  parsedCount: 3,
  processedCount: 3,
  createdCount: 1,
  skippedCount: 0,
  failedCount: 2,
  createdAt: 5,
  updatedAt: 6,
});
const failedItem = (sourceIndex: number, fields: Record<string, unknown>) =>
  doc("importJobItems", {
    jobId: importJob._id,
    userId: TEAK_USER,
    sourceIndex,
    status: "failed",
    type: "text",
    content: "",
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  });
const link = doc("cards", {
  userId: TEAK_USER,
  type: "link",
  content: "https://example.com",
  createdAt: 1,
  updatedAt: 1,
});

const pasteJob = doc("linkPasteJobs", {
  userId: TEAK_USER,
  urls: ["https://a.example"],
  total: 1,
  omittedOverLimit: 0,
  omittedRepeats: 2,
  omittedUnsafe: 1,
  nextIndex: 1,
  created: 1,
  resaved: 0,
  failed: 0,
  attempts: 1,
  status: "done",
  createdAt: 1,
  updatedAt: 1,
});

beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await world.put("exportJobs", [readyExport]);
  await world.put("importJobs", [importJob]);
  await world.put("importJobItems", [
    failedItem(4, { fileName: "photo.png", failureReason: "Too big" }),
    failedItem(1, { content: "https://broken.example" }),
    failedItem(0, { status: "created", content: "fine" }),
  ]);
  await world.put("cards", [link]);
  await world.put("linkChecks", [
    doc("linkChecks", {
      cardId: link._id,
      userId: TEAK_USER,
      outcome: "dead",
      checkedAt: 77,
    }),
  ]);
  await world.put("linkPasteJobs", [pasteJob]);
});

describe("exports", () => {
  test("the latest export, and the week before another may start", async () => {
    const { body } = await callApp(world, "dataExport:getLatestExport");
    expect(body.canStartNew).toBe(false);
    expect(body.quotaResetMs).toBeGreaterThan(5 * DAY);
    expect(body.job).toMatchObject({
      id: readyExport._id,
      status: "ready",
      downloadAvailable: true,
    });
    expect(body.job).not.toHaveProperty("filesIncluded");
  });

  test("/v1 links the download, signed for 15 minutes", async () => {
    const { body } = await callV1(world, "getLatestExport");
    const url = new URL(body.job.downloadUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      `${world.env.FILES_BASE}/${readyExport.artifactKey}`
    );
    const expires = Number(url.searchParams.get("exp")) * 1000;
    expect(expires - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    expect(expires - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(url.searchParams.get("sig")).toMatch(/^[0-9a-f]{64}$/);
    expect(body).toMatchObject({
      canStartNew: false,
      job: { sizeBytes: 1234, filesIncluded: null, stage: null },
    });
  });

  test("a download link only for the caller's ready, unexpired export", async () => {
    const local = await scenario();
    const job = (fields: Record<string, unknown>) =>
      doc("exportJobs", { ...readyExportFields, ...fields });
    const expired = job({ expiresAt: now - 1 });
    const running = job({ status: "running" });
    const theirs = job({ userId: OTHER_USER });
    const outside = job({ artifactKey: `files/${TEAK_USER}/archive.zip` });
    const inUsers = job({ artifactKey: `users/${TEAK_USER}/archive.zip` });
    await local.put("exportJobs", [expired, running, theirs, outside, inUsers]);
    const url = (jobId: string) =>
      exportDownloadUrl(
        { ...local.stores, env: local.env, now, teakUserId: TEAK_USER },
        jobId
      );
    expect(await url(expired._id)).toBeNull();
    expect(await url(running._id)).toBeNull();
    await expect(url(theirs._id)).rejects.toThrow("Export job not found");
    await expect(url(outside._id)).rejects.toThrow(
      "invalid_storage_key_namespace"
    );
    expect(await url(inUsers._id)).toStartWith(
      `${local.env.FILES_BASE}/users/${TEAK_USER}/archive.zip?exp=`
    );
  });

  test("no export yet: one may start now", async () => {
    const empty = await scenario();
    expect((await callApp(empty, "dataExport:getLatestExport")).body).toEqual({
      job: null,
      canStartNew: true,
      quotaResetMs: 0,
    });
  });
});

describe("imports", () => {
  test("the latest import", async () => {
    const { body } = await callApp(world, "dataImport:getLatestImport");
    expect(body).toMatchObject({
      id: importJob._id,
      reportAvailable: false,
      failedCount: 2,
    });
    expect(body).not.toHaveProperty("completedAt");
  });

  test("its failed items, in source order, named by what they held", async () => {
    const { body } = await callApp(
      world,
      "dataImport:getImportFailureSamples",
      {
        jobId: importJob._id,
      }
    );
    expect(body).toEqual([
      {
        sourceIndex: 1,
        item: "https://broken.example",
        reason: "Import failed",
      },
      { sourceIndex: 4, item: "photo.png", reason: "Too big" },
    ]);
  });

  test("failure samples need a session", async () => {
    const answer = await callApp(
      world,
      "dataImport:getImportFailureSamples",
      { jobId: importJob._id },
      { caller: null }
    );
    expect(answer.status).toBe(401);
    expect(answer.body.code).toBe("UNAUTHENTICATED");
  });
});

describe("links", () => {
  test("a dead link's last check", async () => {
    expect(
      (
        await callApp(world, "card/linkCheck:getLinkCheck", {
          cardId: link._id,
        })
      ).body
    ).toEqual({ checkedAt: 77, outcome: "dead" });
  });

  test("a paste's progress, without the unsafe count", async () => {
    const { body } = await callApp(world, "card/pasteLinks:getLinkPaste", {
      jobId: pasteJob._id,
    });
    expect(body).toEqual({
      status: "done",
      total: 1,
      processed: 1,
      created: 1,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 2,
    });
  });

  test("the sample cards' setup runs until its row is gone", async () => {
    expect((await callApp(world, "card/vaultSetup:getVaultSetup")).body).toBe(
      null
    );
    const local = await scenario();
    await local.put("vaultSetups", [
      doc("vaultSetups", { userId: TEAK_USER, startedAt: 12 }),
    ]);
    expect(
      (await callApp(local, "card/vaultSetup:getVaultSetup")).body
    ).toEqual({ startedAt: 12, status: "running" });
  });
});
