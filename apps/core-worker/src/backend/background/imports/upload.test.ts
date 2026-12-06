import { describe, expect, test } from "bun:test";
import {
  ARCHIVE,
  action,
  background,
  call,
  deletedKeys,
  env,
  items,
  jobs,
  NOW,
  outbox,
  recordBothParts,
  recordPart,
  setUpImportWorld,
  startUpload,
  write,
} from "../../test/importsKit";
import { callV1, session as readSession } from "../../test/readCalls";
import { doc, TEAK_USER } from "../../test/vaultScenario";
import { testSession, writeV1 } from "../../test/writeCalls";
import { flushOutbox } from "../dispatch";
import { IMPORT_PART_BYTES, importUserKeyPrefix } from "./constants";
import { markCancelRequested } from "./jobs";
import { expireAbandonedImportUploads } from "./runs";

// An import's upload in the backend (`importUpload.ts`, `recordImportPart`):
// resume, refusals, failed setup and completion, and cancel, and the outbox
// work around a job (the cleanup of the job
// before it, the hourly expiry). The e2e suite runs a whole CSV import.

const kit = setUpImportWorld();

describe("upload", () => {
  test("resume signs the parts still missing, for the same file only", async () => {
    const { jobId } = (await startUpload()).body;
    await recordPart({ jobId, partNumber: 2, etag: "second", size: 10 });
    const { fileName, fileSize, fileLastModified } = ARCHIVE;
    const resumed = await action("importUpload:resumeImportUpload", {
      fileName,
      fileSize,
      fileLastModified,
    });
    expect(resumed.body).toEqual({
      jobId,
      partSize: IMPORT_PART_BYTES,
      uploadedParts: [2],
      parts: [{ partNumber: 1, url: expect.any(String) }],
    });
    const other = await action("importUpload:resumeImportUpload", {
      fileName,
      fileSize: fileSize + 1,
      fileLastModified,
    });
    expect(other.body).toMatchObject({ code: "FILE_MISMATCH" });
    const late = await action(
      "importUpload:resumeImportUpload",
      { fileName, fileSize, fileLastModified },
      NOW + 25 * 60 * 60 * 1000
    );
    expect(late.body).toMatchObject({
      code: "UPLOAD_EXPIRED",
      error: "This upload has expired",
    });
  });

  test("refuses a file the source doesn't take", async () => {
    const wrong = await action("importUpload:createImportUpload", {
      ...ARCHIVE,
      mode: "pocket",
    });
    expect(wrong).toMatchObject({
      status: 400,
      body: {
        code: "INVALID_FILE",
        error: "Choose a .csv or .html or .htm file from Pocket",
      },
    });
    const big = await action("importUpload:createImportUpload", {
      ...ARCHIVE,
      mode: "pocket",
      fileName: "pocket.csv",
    });
    expect(big.body).toMatchObject({
      code: "FILE_TOO_LARGE",
      error: "Pocket files are limited to 20 MiB",
    });
    expect(jobs()).toEqual([]);
  });

  test("a failed upload setup fails the job", async () => {
    kit.coreAnswers["create-multipart"] = ({ key }) => ({ key, uploadId: "" });
    const created = await startUpload();
    expect(created.status).toBe(500);
    expect(jobs()[0]).toMatchObject({
      status: "failed",
      phase: "Import failed",
      failureClass: "upload_setup_failed",
    });
  });

  test("a cancel that lands while R2 creates the upload ends the job", async () => {
    kit.coreAnswers["create-multipart"] = async ({ key }) => {
      const [job] = jobs();
      await write((ctx) => markCancelRequested(ctx, job?._id as string));
      return { key, uploadId: "upload-1" };
    };
    const created = await startUpload();
    expect(created.body).toMatchObject({
      code: "IMPORT_CANCELED",
      error: "The import was canceled",
    });
    expect(kit.coreCalls.map((entry) => entry.op)).toEqual([
      "create-multipart",
      "abort-multipart",
    ]);
    expect(jobs()[0]).toMatchObject({
      status: "canceled",
      phase: "Import canceled",
    });
  });

  test("cancel aborts the upload in flight and ends the job", async () => {
    const { jobId } = (await startUpload()).body;
    const canceled = await action("importUpload:cancelImport", { jobId });
    expect(canceled.body).toEqual({ canceled: true });
    expect(kit.coreCalls.at(-1)).toEqual({
      op: "abort-multipart",
      params: { key: jobs()[0]?.sourceKey, uploadId: "upload-1" },
    });
    expect(jobs()[0]).toMatchObject({
      status: "canceled",
      phase: "Import canceled",
      cancelRequested: true,
    });
    expect(jobs()[0]?.uploadId).toBeUndefined();
    const again = await action("importUpload:cancelImport", { jobId });
    expect(again.body).toEqual({ canceled: false });
  });

  test("a failed completion queues the source for deletion", async () => {
    const { jobId } = (await startUpload()).body;
    await recordBothParts(jobId);
    kit.coreAnswers["complete-multipart"] = ({ key }) => ({
      etag: "joined",
      key,
      size: 1,
    });
    const completed = await action("importUpload:completeImportUpload", {
      jobId,
    });
    expect(completed.body).toMatchObject({
      code: "INVALID_UPLOAD",
      error: "Completed upload size is invalid",
    });
    expect(deletedKeys()).toEqual([jobs()[0]?.sourceKey]);
    expect(jobs()[0]).toMatchObject({ status: "uploading" });
    expect(jobs()[0]?.completionClaim).toBeUndefined();
  });

  test("a finished job is cleaned up once the next import starts", async () => {
    const first = (await startUpload()).body.jobId as string;
    await recordBothParts(first);
    await action("importUpload:completeImportUpload", { jobId: first });
    const failedItem = doc("importJobItems", {
      jobId: first,
      userId: TEAK_USER,
      sourceIndex: 0,
      status: "failed",
      type: "image",
      content: "",
      extractedFileKey: `${importUserKeyPrefix(kit.world.env, TEAK_USER)}/import-${first}/item-0/file/a.png`,
      createdAt: 1,
      updatedAt: 1,
    });
    await kit.world.put("importJobItems", [failedItem]);
    await call("finishImportJob", {
      jobId: first,
      status: "completed",
    });
    const second = (await startUpload()).body.jobId as string;
    expect(outbox().filter((row) => row.kind === "cleanupImport")).toEqual([
      expect.objectContaining({
        key: `importCleanup:${first}`,
        params: { jobId: first },
      }),
    ]);
    const source = jobs().find((job) => job._id === first)?.sourceKey;
    await flushOutbox(background());
    expect(jobs().map((job) => job._id)).toEqual([second]);
    expect(items()).toEqual([]);
    expect(kit.bindings.deletions.flatMap((item) => item.keys).sort()).toEqual(
      [source, failedItem.extractedFileKey].sort()
    );
    expect(outbox().find((row) => row.kind === "cleanupImport")?.state).toBe(
      "done"
    );
  });

  test("the hourly sweep expires an upload nobody finished", async () => {
    const { jobId } = (await startUpload()).body;
    const later = NOW + 25 * 60 * 60 * 1000;
    expect(await expireAbandonedImportUploads(background(later))).toBe(1);
    expect(kit.coreCalls.at(-1)).toMatchObject({ op: "abort-multipart" });
    expect(jobs()[0]).toMatchObject({
      _id: jobId,
      status: "failed",
      failureClass: "upload_expired",
      completedAt: later,
    });
    expect(deletedKeys()).toEqual([jobs()[0]?.sourceKey]);
    expect(await expireAbandonedImportUploads(background(later))).toBe(0);
  });
});

describe("/v1 imports", () => {
  test("a Teak app starts an import, follows it and cancels it", async () => {
    const session = testSession(TEAK_USER);
    const started = await writeV1(kit.world, "createImport", {
      session,
      env: env(),
      body: ARCHIVE,
    });
    expect(started.status).toBe(200);
    const { id } = started.body;
    expect(started.body).toMatchObject({ id, uploadedParts: [] });
    const recorded = await writeV1(kit.world, "recordImportPart", {
      session,
      env: env(),
      params: { importId: id },
      body: { partNumber: 2, etag: "second", size: 10 },
    });
    expect(recorded.status).toBe(204);
    const latest = await callV1(kit.world, "getLatestImport", {}, undefined, {
      caller: readSession(),
    });
    expect(latest.body.import).toMatchObject({ id, mode: ARCHIVE.mode });
    const canceled = await writeV1(kit.world, "cancelImport", {
      session,
      env: env(),
      params: { importId: id },
    });
    expect(canceled.body).toEqual({ canceled: true });
  });
});
