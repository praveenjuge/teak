import { describe, expect, test } from "bun:test";
import { buildFileSigningPayload, hmacSha256Hex } from "@teak/files-protocol";
import {
  ARCHIVE,
  action,
  background,
  call,
  deletedKeys,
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
import { callApp as callRead } from "../../test/readCalls";
import { doc, TEAK_USER } from "../../test/vaultScenario";
import { flushOutbox } from "../dispatch";
import { IMPORT_PART_BYTES, importUserKeyPrefix } from "./constants";
import { markCancelRequested } from "./jobs";
import { expireAbandonedImportUploads } from "./runs";

// An import's upload on teak-api (`importUpload.ts`, `recordImportPart`):
// create, record parts, resume, complete, cancel and the report link, each
// answered as Convex answers it, and the outbox work around a job (its
// Workflow, the cleanup of the job before it, the hourly expiry).

const kit = setUpImportWorld();

describe("upload", () => {
  test("create, record the parts and complete: the job waits for its Workflow", async () => {
    const created = await startUpload();
    expect(created.status).toBe(200);
    const { jobId } = created.body;
    expect(created.body).toEqual({
      jobId,
      partSize: IMPORT_PART_BYTES,
      uploadedParts: [],
      parts: [
        { partNumber: 1, url: expect.any(String) },
        { partNumber: 2, url: expect.any(String) },
      ],
    });
    const [job] = jobs();
    expect(job).toMatchObject({
      _id: jobId,
      userId: TEAK_USER,
      mode: "archive",
      status: "uploading",
      phase: "Uploading",
      uploadId: "upload-1",
      cancelRequested: false,
      parsedCount: 0,
      uploadExpiresAt: NOW + 24 * 60 * 60 * 1000,
    });
    expect(job?.sourceKey).toStartWith(
      `${importUserKeyPrefix(kit.world.env, TEAK_USER)}/pending/import-source/`
    );
    expect(kit.coreCalls[0]).toEqual({
      op: "create-multipart",
      params: { key: job?.sourceKey, contentType: "application/zip" },
    });

    const badSize = await recordPart({
      jobId,
      partNumber: 1,
      etag: "x",
      size: 5,
    });
    expect(badSize).toMatchObject({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Uploaded part metadata is invalid",
      },
    });
    await recordPart({
      jobId,
      partNumber: 1,
      etag: '"first"',
      size: IMPORT_PART_BYTES,
    });
    const early = await action("importUpload:completeImportUpload", { jobId });
    expect(early.body).toMatchObject({
      code: "INCOMPLETE_UPLOAD",
      error: "Not all upload parts are present",
    });

    await recordBothParts(jobId);
    expect(jobs()[0]?.uploadedParts).toEqual([
      { partNumber: 1, etag: "first", size: IMPORT_PART_BYTES },
      { partNumber: 2, etag: "second", size: 10 },
    ]);
    const completed = await action("importUpload:completeImportUpload", {
      jobId,
    });
    expect(completed).toEqual({ status: 200, body: null });
    expect(kit.coreCalls.at(-1)).toEqual({
      op: "complete-multipart",
      params: {
        key: job?.sourceKey,
        uploadId: "upload-1",
        expectedSize: ARCHIVE.fileSize,
        parts: [
          { partNumber: 1, etag: "first" },
          { partNumber: 2, etag: "second" },
        ],
      },
    });
    const queued = jobs()[0];
    expect(queued).toMatchObject({
      status: "queued",
      phase: "Waiting to parse",
      stagedItems: { pages: 0, parts: 0, cursor: 0, part: 1, offset: 0 },
      workflowId: `import-${jobId}`,
    });
    expect(queued?.uploadId).toBeUndefined();
    expect(queued?.uploadedParts).toBeUndefined();
    expect(queued?.completionClaim).toBeUndefined();
    expect(outbox()).toEqual([
      expect.objectContaining({
        instanceId: `import-${jobId}`,
        key: `import:${jobId}`,
        kind: "import",
        params: { jobId },
        state: "pending",
      }),
    ]);

    const again = await startUpload();
    expect(again.body).toMatchObject({
      code: "IMPORT_ACTIVE",
      error: "An import is already active",
    });
  });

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

  test("the report link downloads the report as text", async () => {
    const { jobId } = (await startUpload()).body;
    const none = await action("importUpload:getImportReportUrl", { jobId });
    expect(none).toMatchObject({
      status: 500,
      body: { code: "INTERNAL_ERROR" },
    });
    const reportKey = `${importUserKeyPrefix(kit.world.env, TEAK_USER)}/imports/${jobId}/error-report.txt`;
    expect(
      (
        await call("mutation", "dataImport:finishJob", {
          jobId,
          status: "completed",
          reportKey,
        })
      ).ok
    ).toBe(true);
    const link = await action("importUpload:getImportReportUrl", { jobId });
    expect(link.status).toBe(200);
    const url = new URL(link.body);
    expect(`${url.origin}${url.pathname}`).toBe(
      `${kit.world.env.FILES_BASE}/${reportKey}`
    );
    const exp = url.searchParams.get("exp") as string;
    expect(url.searchParams.get("ct")).toBe("text/plain; charset=utf-8");
    expect(url.searchParams.get("cd")).toBe(
      'attachment; filename="teak-import-report.txt"'
    );
    expect(url.searchParams.get("sig")).toBe(
      await hmacSha256Hex(
        kit.world.env.FILES_SIGNING_SECRET as string,
        buildFileSigningPayload({
          key: reportKey,
          exp,
          contentType: "text/plain; charset=utf-8",
          contentDisposition: 'attachment; filename="teak-import-report.txt"',
        })
      )
    );
    const latest = await callRead(kit.world, "dataImport:getLatestImport");
    expect(latest.body).toMatchObject({
      id: jobId,
      status: "completed",
      phase: "Import complete",
      reportAvailable: true,
    });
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
    await call("mutation", "dataImport:finishJob", {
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
    const deletions = kit.dispatched.filter(
      (item) => item.type === "delete-objects"
    );
    expect(deletions.flatMap((item) => item.keys).sort()).toEqual(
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
