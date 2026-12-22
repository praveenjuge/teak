import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { outboxFlush } from "../../../backend/background/dispatch";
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
  sessions,
  setUpImportWorld,
  startUpload,
} from "../../../backend/test/importsKit";
import {
  callV1,
  session as readSession,
} from "../../../backend/test/readCalls";
import { doc, TEAK_USER } from "../../../backend/test/vaultScenario";
import { testSession, writeV1 } from "../../../backend/test/writeCalls";
import { IMPORT_PART_BYTES, importUserKeyPrefix } from "./constants";
import { expireAbandonedImportUploads } from "./runs";

const kit = setUpImportWorld();

describe("upload", () => {
  it.live("resume signs the parts still missing, for the same file only", () =>
    Effect.gen(function* () {
      const { jobId } = (yield* startUpload()).body;
      yield* recordPart({ jobId, partNumber: 2, etag: "second", size: 10 });
      const { fileName, fileSize, fileLastModified } = ARCHIVE;
      const resumed = yield* action("importUpload:resumeImportUpload", {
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
      const other = yield* action("importUpload:resumeImportUpload", {
        fileName,
        fileSize: fileSize + 1,
        fileLastModified,
      });
      expect(other.body).toMatchObject({ code: "FILE_MISMATCH" });
      const late = yield* action(
        "importUpload:resumeImportUpload",
        { fileName, fileSize, fileLastModified },
        NOW + 25 * 60 * 60 * 1000
      );
      expect(late.body).toMatchObject({
        code: "UPLOAD_EXPIRED",
        error: "This upload has expired",
      });
    })
  );

  it.live("refuses a file the source doesn't take", () =>
    Effect.gen(function* () {
      const wrong = yield* action("importUpload:createImportUpload", {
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
      const big = yield* action("importUpload:createImportUpload", {
        ...ARCHIVE,
        mode: "pocket",
        fileName: "pocket.csv",
      });
      expect(big.body).toMatchObject({
        code: "FILE_TOO_LARGE",
        error: "Pocket files are limited to 20 MiB",
      });
      expect(jobs()).toEqual([]);
    })
  );

  it.live("a failed upload setup leaves no job", () =>
    Effect.gen(function* () {
      kit.coreAnswers["create-multipart"] = ({ key }) => ({
        key,
        uploadId: "",
      });
      const created = yield* startUpload();
      expect(created.status).toBe(500);
      expect(jobs()).toEqual([]);
      expect(sessions()).toEqual([]);
    })
  );

  it.live(
    "an import refused once R2 started its upload aborts that upload",
    () =>
      Effect.gen(function* () {
        yield* startUpload();
        const second = yield* startUpload();
        expect(second.body).toMatchObject({ code: "IMPORT_ACTIVE" });
        expect(kit.coreCalls.map((entry) => entry.op)).toEqual([
          "create-multipart",
          "create-multipart",
          "abort-multipart",
        ]);
        expect(jobs()).toHaveLength(1);
        expect(sessions()).toHaveLength(1);
      })
  );

  it.live("cancel aborts the upload in flight and ends the job", () =>
    Effect.gen(function* () {
      const { jobId } = (yield* startUpload()).body;
      const canceled = yield* action("importUpload:cancelImport", { jobId });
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
      expect(sessions()).toEqual([]);
      const again = yield* action("importUpload:cancelImport", { jobId });
      expect(again.body).toEqual({ canceled: false });
    })
  );

  it.live("a failed completion queues the source for deletion", () =>
    Effect.gen(function* () {
      const { jobId } = (yield* startUpload()).body;
      yield* recordBothParts(jobId);
      kit.coreAnswers["complete-multipart"] = ({ key }) => ({
        etag: "joined",
        key,
        size: 1,
      });
      const completed = yield* action("importUpload:completeImportUpload", {
        jobId,
      });
      expect(completed.body).toMatchObject({
        code: "INVALID_UPLOAD",
        error: "Completed upload size is invalid",
      });
      expect(deletedKeys()).toEqual([jobs()[0]?.sourceKey]);
      expect(jobs()[0]).toMatchObject({ status: "uploading" });
      expect(jobs()[0]?.completionClaim).toBeUndefined();
    })
  );

  it.live("a finished job is cleaned up once the next import starts", () =>
    Effect.gen(function* () {
      const first = (yield* startUpload()).body.jobId as string;
      yield* recordBothParts(first);
      yield* action("importUpload:completeImportUpload", { jobId: first });
      const failedItem = doc("importJobItems", {
        jobId: first,
        sourceIndex: 0,
        status: "failed",
        type: "image",
        content: "",
        extractedFileKey: `${importUserKeyPrefix(kit.world.env, TEAK_USER)}/import-${first}/item-0/file/a.png`,
        createdAt: 1,
        updatedAt: 1,
      });
      yield* kit.world.put("importJobItems", [failedItem]);
      yield* call("finishImportJob", {
        jobId: first,
        status: "completed",
      });
      const second = (yield* startUpload()).body.jobId as string;
      expect(outbox().filter((row) => row.kind === "cleanupImport")).toEqual([
        expect.objectContaining({
          key: `importCleanup:${first}`,
          params: { jobId: first },
        }),
      ]);
      const source = jobs().find((job) => job._id === first)?.sourceKey;
      yield* outboxFlush(background());
      expect(jobs().map((job) => job._id)).toEqual([second]);
      expect(items()).toEqual([]);
      expect(
        kit.bindings.deletions.flatMap((item) => item.keys).sort()
      ).toEqual([source, failedItem.extractedFileKey].sort());
      expect(outbox().find((row) => row.kind === "cleanupImport")?.state).toBe(
        "done"
      );
    })
  );

  it.live("the hourly sweep expires an upload nobody finished", () =>
    Effect.gen(function* () {
      const { jobId } = (yield* startUpload()).body;
      const later = NOW + 25 * 60 * 60 * 1000;
      expect(yield* expireAbandonedImportUploads(background(later))).toBe(1);
      expect(kit.coreCalls.at(-1)).toMatchObject({ op: "abort-multipart" });
      expect(jobs()[0]).toMatchObject({
        _id: jobId,
        status: "failed",
        failureClass: "upload_expired",
        completedAt: later,
      });
      expect(deletedKeys()).toEqual([jobs()[0]?.sourceKey]);
      expect(yield* expireAbandonedImportUploads(background(later))).toBe(0);
    })
  );
});

describe("/v1 imports", () => {
  it.live("a Teak app starts an import, follows it and cancels it", () =>
    Effect.gen(function* () {
      const session = testSession(TEAK_USER);
      const started = yield* writeV1(kit.world, "createImport", {
        session,
        env: env(),
        body: ARCHIVE,
      });
      expect(started.status).toBe(200);
      const { id } = started.body;
      expect(started.body).toMatchObject({ id, uploadedParts: [] });
      const recorded = yield* writeV1(kit.world, "recordImportPart", {
        session,
        env: env(),
        params: { importId: id },
        body: { partNumber: 2, etag: "second", size: 10 },
      });
      expect(recorded.status).toBe(204);
      const latest = yield* callV1(
        kit.world,
        "getLatestImport",
        {},
        undefined,
        {
          caller: readSession(),
        }
      );
      expect(latest.body.import).toMatchObject({ id, mode: ARCHIVE.mode });
      const canceled = yield* writeV1(kit.world, "cancelImport", {
        session,
        env: env(),
        params: { importId: id },
      });
      expect(canceled.body).toEqual({ canceled: true });
    })
  );
});
