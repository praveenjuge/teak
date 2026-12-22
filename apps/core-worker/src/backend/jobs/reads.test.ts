import { beforeAll, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { callApp } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { exportDownloadLink } from "./exports";

const DAY = 24 * 60 * 60 * 1000;
let world: Scenario;

const now = Date.now();
const readyExportFields = {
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
const importJob = doc("importJobs", {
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
    sourceIndex,
    status: "failed",
    type: "text",
    content: "",
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  });
beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await world.put("importJobs", [importJob]);
  await world.put("importJobItems", [
    failedItem(4, { fileName: "photo.png", failureReason: "Too big" }),
    failedItem(1, { content: "https://broken.example" }),
    failedItem(0, { status: "created", content: "fine" }),
  ]);
});

describe("exports", () => {
  test("a download link only for the caller's ready, unexpired export", async () => {
    const local = await scenario();
    const job = (fields: Record<string, unknown>) =>
      doc("exportJobs", { ...readyExportFields, ...fields });
    const expired = job({ expiresAt: now - 1 });
    const running = job({ status: "running" });
    const outside = job({ artifactKey: `files/${TEAK_USER}/archive.zip` });
    const inUsers = job({ artifactKey: `users/${TEAK_USER}/archive.zip` });
    await local.put("exportJobs", [expired, running, outside, inUsers]);
    const url = (jobId: string) =>
      exportDownloadLink(
        { ...local.stores, env: local.env, now, teakUserId: TEAK_USER },
        jobId
      );
    expect(await Effect.runPromise(url(expired._id))).toBeNull();
    expect(await Effect.runPromise(url(running._id))).toBeNull();
    await expect(Effect.runPromise(url(outside._id))).rejects.toThrow(
      "invalid_storage_key_namespace"
    );
    expect(await Effect.runPromise(url(inUsers._id))).toStartWith(
      `${local.env.FILES_BASE}/users/${TEAK_USER}/archive.zip?exp=`
    );
  });
});

describe("imports", () => {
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
