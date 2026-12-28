import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { MAX_FILE_SIZE } from "@teak/shared/fileFormats";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { MARKDOWN_CONTENT_MAX_BYTES } from "@teak/shared/markdown";
import { Effect } from "effect";
import { outboxFlush } from "../background/dispatch";
import { accountStorageObjects } from "../global/schema";
import { backgroundFor, fakeCore } from "../test/fakeCore";
import { selectRows } from "../test/storage";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, testSession, writeApp, writeV1 } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { storeCardFile } from "./fileCards";
import { finishPendingUpload } from "./finishUpload";
import { expiredUploadSessionsCleanup, MULTIPART_PART_SIZE } from "./multipart";
import { pendingCardNow } from "./pendingCards";

// Files into cards in the backend: a direct upload (`cards:uploadAndCreateCard`
// then `cards:finalizeUploadedCard`), one in parts (`fileUploads:*`), the
// same through `/v1` (`POST /v1/uploads`, a file card from `POST /v1/cards`)
// and the extension's page snapshots.

let world: Scenario;
const core = fakeCore(() => world);
const PREFIX = `${filesCardKeyPrefix("", TEAK_USER)}/`;
const PENDING = `${PREFIX}upload-pending-v2/`;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      world.env = core.env();
      core.calls.length = 0;
      core.answers = {
        "create-multipart": ({ key }) => ({ key, uploadId: "upload-1" }),
        "complete-multipart": ({ key, expectedSize }) => ({
          etag: "joined",
          key,
          size: expectedSize,
        }),
        "abort-multipart": () => ({ aborted: true }),
        "delete-object": () => ({ deleted: true }),
        "finalize-upload": ({ destinationKey }) => ({
          destinationKey,
          sourceEtag: "source",
          storedEtag: "stored",
          storedFileSize: 2048,
          storedMimeType: "application/pdf",
        }),
      };
      yield* world.put("users", [userDoc()]);
    })
  )
);

const owned = Effect.fnUntraced(function* () {
  return (yield* selectRows<{ key: string }>(
    world.writeStores.global,
    accountStorageObjects
  )).map((row) => row.key);
});

const outbox = () => documents(world, vault.workflowDispatches);
const deletedKeys = () =>
  outbox()
    .filter((row) => row.kind === "deleteObjects")
    .flatMap((row) => row.keys as string[]);

describe("a direct upload", () => {
  it.live("uploadAndCreateCard signs a pending key the owner owns", () =>
    Effect.gen(function* () {
      const answer = yield* writeApp(world, "cards:uploadAndCreateCard", {
        fileName: "paper.pdf",
        fileType: "application/pdf",
        fileSize: 2048,
      });
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        success: true,
        uploadKey: expect.stringMatching(/-paper\.pdf$/u),
        uploadUrl: expect.stringContaining("https://files.example.test/"),
      });
      expect(answer.body.uploadKey).toStartWith(`${PENDING}file/`);
      expect(yield* owned()).toEqual([answer.body.uploadKey]);
    })
  );

  it.live("uploadAndCreateCard answers each refusal with its code", () =>
    Effect.gen(function* () {
      const mismatch = yield* writeApp(world, "cards:uploadAndCreateCard", {
        fileName: "paper.pdf",
        fileType: "application/pdf",
        fileSize: 2048,
        cardType: "image",
      });
      expect(mismatch.body).toEqual({
        success: false,
        errorCode: "TYPE_MISMATCH",
        error: "Uploaded file does not match expected image type",
      });
      const tooLarge = yield* writeApp(world, "cards:uploadAndCreateCard", {
        fileName: "big.pdf",
        fileType: "application/pdf",
        fileSize: MAX_FILE_SIZE + 1,
      });
      expect(tooLarge.body).toMatchObject({
        success: false,
        errorCode: "FILE_TOO_LARGE",
      });
      const signedOut = yield* writeApp(
        world,
        "cards:uploadAndCreateCard",
        { fileName: "a.pdf", fileType: "application/pdf", fileSize: 1 },
        { teakUserId: null }
      );
      expect(signedOut.body).toEqual({
        success: false,
        error: "User must be authenticated",
      });
      expect(yield* owned()).toEqual([]);
    })
  );

  it.live("finalizeUploadedCard makes the card from the stored file", () =>
    Effect.gen(function* () {
      const pending = `${PENDING}file/abc-paper.pdf`;
      const answer = yield* writeApp(world, "cards:finalizeUploadedCard", {
        fileKey: pending,
        fileName: "paper.pdf",
        fileSize: 2048,
        fileType: "application/pdf",
        tags: ["reading"],
        source: "web",
      });
      expect(answer.body).toEqual({
        success: true,
        cardId: expect.any(String),
      });
      const [card] = documents(world, vault.cards);
      expect(card).toMatchObject({
        _id: answer.body.cardId,
        type: "document",
        metadataTitle: "paper.pdf",
        tags: ["reading"],
        fileMetadata: { fileName: "paper.pdf", fileSize: 2048 },
      });
      expect(card?.fileKey).toStartWith(`${PREFIX}stored/file/`);
      expect(core.calls.at(-1)).toEqual({
        op: "finalize-upload",
        params: expect.objectContaining({
          destinationKey: card?.fileKey,
          expectedSize: 2048,
          sourceKey: pending,
        }),
      });
      expect(yield* owned()).toEqual([card?.fileKey]);
      expect(outbox().map((row) => row.kind)).toContain("cardProcessing");
      expect(deletedKeys()).toEqual([pending]);
    })
  );

  it.live("takes a file under another name for its type", () =>
    Effect.gen(function* () {
      // What macOS calls a WAV file.
      const file = {
        fileName: "memo.wav",
        fileSize: 2048,
        fileType: "audio/vnd.wave",
      };
      const signed = yield* writeApp(world, "cards:uploadAndCreateCard", file);
      expect(signed.body).toMatchObject({ success: true });
      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        destinationKey,
        sourceEtag: "source",
        storedEtag: "stored",
        storedFileSize: file.fileSize,
        storedMimeType: file.fileType,
      });
      const saved = yield* writeApp(world, "cards:finalizeUploadedCard", {
        ...file,
        fileKey: signed.body.uploadKey,
      });
      expect(saved.body).toMatchObject({ success: true });
      expect(documents(world, vault.cards)).toEqual([
        expect.objectContaining({ type: "audio" }),
      ]);
    })
  );

  it.live("takes a file under a type no format has, by its name", () =>
    Effect.gen(function* () {
      // What Linux calls a Figma file.
      const file = {
        fileName: "design.fig",
        fileSize: 2048,
        fileType: "application/x-xfig",
      };
      const signed = yield* writeApp(world, "cards:uploadAndCreateCard", file);
      expect(signed.body).toMatchObject({ success: true });
      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        destinationKey,
        sourceEtag: "source",
        storedEtag: "stored",
        storedFileSize: file.fileSize,
        storedMimeType: file.fileType,
      });
      const saved = yield* writeApp(world, "cards:finalizeUploadedCard", {
        ...file,
        fileKey: signed.body.uploadKey,
      });
      expect(saved.body).toMatchObject({ success: true });
      expect(documents(world, vault.cards)).toEqual([
        expect.objectContaining({
          fileMetadata: expect.objectContaining({
            mimeType: "application/octet-stream",
          }),
          type: "document",
        }),
      ]);
    })
  );

  const picture = (fileName: string, fileType: string, decoded: string) => {
    core.answers["finalize-image-upload"] = ({ destinationKey }) => ({
      decodedFormat: decoded,
      destinationKey,
      height: 480,
      sourceEtag: "source",
      storedEtag: "stored",
      storedFileSize: 2048,
      storedMimeType: decoded,
      width: 640,
    });
    return writeApp(world, "cards:finalizeUploadedCard", {
      cardType: "image",
      fileKey: `${PENDING}file/abc-${fileName}`,
      fileName,
      fileSize: 2048,
      fileType,
    });
  };

  it.live.each([
    ["photo.jpg", "image/jpeg", "image/webp", "photo.webp", "image"],
    ["Shot 1.2.png", "image/png", "image/jpeg", "Shot 1.2.jpg", "image"],
    ["photo.JPG", "image/jpeg", "image/avif", "photo.avif", "image"],
    ["jpg", "image/jpeg", "image/webp", "jpg.webp", "image"],
    ["scan.jpg", "image/jpeg", "image/tiff", "scan.tiff", "image"],
    ["loop.png", "image/png", "image/gif", "loop.gif", "video"],
    ["photo.jpeg", "image/jpeg", "image/jpeg", "photo.jpeg", "image"],
    [
      `${"n".repeat(236)}.jpg`,
      "image/jpeg",
      "image/webp",
      `${"n".repeat(235)}.webp`,
      "image",
    ],
    [
      `${"n".repeat(234)}\u{1F9E1}.jpg`,
      "image/jpeg",
      "image/webp",
      `${"n".repeat(234)}.webp`,
      "image",
    ],
  ])(
    "keeps a picture under the ending its bytes call for",
    ([fileName, fileType, decoded, kept, type]) =>
      Effect.gen(function* () {
        const saved = yield* picture(fileName, fileType, decoded);
        expect(saved.body).toMatchObject({ success: true });
        expect(documents(world, vault.cards)).toEqual([
          expect.objectContaining({
            fileMetadata: expect.objectContaining({
              fileName: kept,
              height: 480,
              mimeType: decoded,
              width: 640,
            }),
            metadataTitle: kept,
            type,
          }),
        ]);
      })
  );

  it.live("refuses a picture decoded as a type Teak doesn't keep", () =>
    Effect.gen(function* () {
      const saved = yield* picture("photo.jpg", "image/jpeg", "image/jxl");
      expect(saved.body).toMatchObject({
        success: false,
        errorCode: "TYPE_MISMATCH",
      });
      expect(documents(world, vault.cards)).toEqual([]);
    })
  );

  it.live(
    "finalizeUploadedCard refuses another account's key and a missing file",
    () =>
      Effect.gen(function* () {
        const foreign = yield* writeApp(world, "cards:finalizeUploadedCard", {
          fileKey: "users/someone/cards/upload-pending-v2/file/x.pdf",
          fileName: "x.pdf",
          fileSize: 10,
          fileType: "application/pdf",
        });
        expect(foreign.body).toEqual({
          success: false,
          errorCode: "INVALID_STORAGE_KEY",
          error: "Uploaded file key does not belong to the current user",
        });
        core.answers["finalize-upload"] = { fail: "NOT_FOUND" };
        const missing = yield* writeApp(world, "cards:finalizeUploadedCard", {
          fileKey: `${PENDING}file/gone.pdf`,
          fileName: "gone.pdf",
          fileSize: 10,
          fileType: "application/pdf",
        });
        expect(missing.body).toEqual({
          success: false,
          errorCode: "INVALID_INPUT",
          error: "Uploaded file was not found",
        });
        expect(documents(world, vault.cards)).toEqual([]);
      })
  );
});

describe("an upload in parts", () => {
  const FILE = {
    fileName: "talk.mp4",
    fileSize: MULTIPART_PART_SIZE * 2 + 100,
    fileType: "video/mp4",
    fileLastModified: 1_700_000_000_000,
  };

  it.live("prepare, record each part, complete, then finalize", () =>
    Effect.gen(function* () {
      const prepared = yield* writeApp(
        world,
        "fileUploads:prepareMultipartUpload",
        FILE
      );
      expect(prepared.status).toBe(200);
      const { sessionId, uploadKey } = prepared.body;
      expect(prepared.body).toEqual({
        sessionId,
        uploadKey,
        partSize: MULTIPART_PART_SIZE,
        uploadedParts: [],
        partUrls: [1, 2, 3].map((partNumber) => ({
          partNumber,
          uploadUrl: expect.any(String),
        })),
      });
      expect(uploadKey).toMatch(/^.+\/upload-pending-v2\/file\/.+-talk\.mp4$/u);
      expect(yield* owned()).toEqual([uploadKey]);
      expect(core.calls[0]).toEqual({
        op: "create-multipart",
        params: { key: uploadKey, contentType: "video/mp4" },
      });

      const record = (
        partNumber: number,
        size: number,
        etag = `"e${partNumber}"`
      ) =>
        writeApp(world, "fileUploads:recordMultipartPart", {
          sessionId,
          partNumber,
          etag,
          size,
        });
      expect((yield* record(1, 10)).body).toMatchObject({
        code: "INVALID_INPUT",
        error: "Uploaded part metadata is invalid",
      });
      expect((yield* record(1, MULTIPART_PART_SIZE)).body).toBeNull();
      const early = yield* writeApp(
        world,
        "fileUploads:completeMultipartUpload",
        {
          sessionId,
        }
      );
      expect(early.status).toBe(409);
      expect(early.body).toMatchObject({
        code: "CONFLICT",
        error: "Upload has incomplete parts",
      });

      const resumed = yield* writeApp(
        world,
        "fileUploads:prepareMultipartUpload",
        FILE
      );
      expect(resumed.body).toMatchObject({
        sessionId,
        uploadKey,
        uploadedParts: [1],
      });
      expect(
        resumed.body.partUrls.map(
          (part: { partNumber: number }) => part.partNumber
        )
      ).toEqual([2, 3]);

      yield* record(2, MULTIPART_PART_SIZE);
      yield* record(3, 100);
      const completed = yield* writeApp(
        world,
        "fileUploads:completeMultipartUpload",
        { sessionId }
      );
      expect(completed.body).toEqual({
        uploadKey,
        etag: "joined",
        size: FILE.fileSize,
      });
      expect(documents(world, vault.fileUploadSessions)[0]).toMatchObject({
        status: "completed",
        completedEtag: "joined",
        completedSize: FILE.fileSize,
      });
      const calls = core.calls.length;
      const again = yield* writeApp(
        world,
        "fileUploads:completeMultipartUpload",
        {
          sessionId,
        }
      );
      expect(again.body).toEqual(completed.body);
      expect(core.calls.length).toBe(calls);

      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        destinationKey,
        sourceEtag: "joined",
        storedEtag: "stored",
        storedFileSize: FILE.fileSize,
        storedMimeType: "video/mp4",
      });
      const finalized = yield* writeApp(world, "cards:finalizeUploadedCard", {
        fileKey: uploadKey,
        fileName: FILE.fileName,
        fileSize: FILE.fileSize,
        fileType: FILE.fileType,
        fileEtag: "joined",
      });
      expect(finalized.body).toEqual({
        success: true,
        cardId: expect.any(String),
      });
      expect(documents(world, vault.fileUploadSessions)).toEqual([]);
      expect(deletedKeys()).toEqual([uploadKey]);
    })
  );

  it.live(
    "refuses a small file, and a part for a session not the caller's",
    () =>
      Effect.gen(function* () {
        const small = yield* writeApp(
          world,
          "fileUploads:prepareMultipartUpload",
          {
            ...FILE,
            fileSize: 1024,
          }
        );
        expect(small.body).toMatchObject({
          code: "INVALID_INPUT",
          error: "Multipart upload is reserved for large files",
        });
        const missing = yield* writeApp(
          world,
          "fileUploads:recordMultipartPart",
          {
            sessionId: "k0000000000000000000000000000zzz",
            partNumber: 1,
            etag: "e",
            size: 1,
          }
        );
        expect(missing.status).toBe(404);
        expect(missing.body).toMatchObject({
          code: "NOT_FOUND",
          error: "Upload expired",
        });
        const signedOut = yield* writeApp(
          world,
          "fileUploads:prepareMultipartUpload",
          FILE,
          { teakUserId: null }
        );
        expect(signedOut.status).toBe(401);
      })
  );

  it.live(
    "the hourly sweep deletes expired sessions, aborting live uploads",
    () =>
      Effect.gen(function* () {
        const session = (status: string, expiresAt: number) =>
          doc("fileUploadSessions", {
            teakUserId: TEAK_USER,
            sourceKey: `${PENDING}file/${status}.mp4`,
            uploadId: `upload-${status}`,
            fileName: `${status}.mp4`,
            fileSize: 1,
            fileType: "video/mp4",
            fileLastModified: 1,
            partSize: MULTIPART_PART_SIZE,
            parts: [],
            status,
            expiresAt,
            createdAt: 1,
            updatedAt: 1,
          });
        yield* world.put("fileUploadSessions", [
          session("uploading", Date.now() - 1000),
          session("completed", Date.now() - 1000),
          session("aborted", Date.now() + 60_000),
        ]);
        expect(
          yield* expiredUploadSessionsCleanup(backgroundFor(world, core))
        ).toBe(2);
        expect(core.calls).toEqual([
          {
            op: "abort-multipart",
            params: {
              key: `${PENDING}file/uploading.mp4`,
              uploadId: "upload-uploading",
            },
          },
        ]);
        expect(
          documents(world, vault.fileUploadSessions).map((row) => row.status)
        ).toEqual(["aborted"]);
      })
  );
});

describe("/v1 uploads", () => {
  it.live("a Teak app uploads a large file in parts", () =>
    Effect.gen(function* () {
      const session = testSession(TEAK_USER);
      const prepared = yield* writeV1(world, "prepareMultipartUpload", {
        session,
        body: {
          fileName: "talk.mp4",
          fileSize: MULTIPART_PART_SIZE + 100,
          fileType: "video/mp4",
          fileLastModified: 1_700_000_000_000,
        },
      });
      expect(prepared.status).toBe(200);
      const { sessionId, uploadKey } = prepared.body;
      expect(prepared.body.partUrls).toHaveLength(2);
      for (const [partNumber, size] of [
        [1, MULTIPART_PART_SIZE],
        [2, 100],
      ] as const) {
        const recorded = yield* writeV1(world, "recordMultipartPart", {
          session,
          params: { sessionId },
          body: { partNumber, etag: `"e${partNumber}"`, size },
        });
        expect(recorded.status).toBe(204);
      }
      const completed = yield* writeV1(world, "completeMultipartUpload", {
        session,
        params: { sessionId },
      });
      expect(completed.status).toBe(200);
      expect(completed.body).toMatchObject({ uploadKey });
    })
  );

  it.live("POST /v1/uploads mints a pending upload", () =>
    Effect.gen(function* () {
      const answer = yield* writeV1(world, "createUpload", {
        body: {
          fileName: "notes.md",
          fileSize: 100,
          mimeType: "text/markdown",
        },
      });
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        expiresIn: 600,
        fileKey: expect.stringMatching(/-notes\.md$/u),
        maxFileSize: MARKDOWN_CONTENT_MAX_BYTES,
        method: "PUT",
        uploadUrl: expect.any(String),
      });
      expect(yield* owned()).toEqual([answer.body.fileKey]);
      const invalid = yield* writeV1(world, "createUpload", {
        body: { fileName: "", fileSize: 1, mimeType: "text/plain" },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.body.code).toBe("INVALID_INPUT");
    })
  );

  it.live(
    "POST /v1/cards with an uploaded file finalizes it, with no card in the answer",
    () =>
      Effect.gen(function* () {
        const pending = `${PENDING}file/abc-paper.pdf`;
        const answer = yield* writeV1(world, "createCard", {
          body: {
            fileKey: pending,
            fileName: "paper.pdf",
            fileSize: 2048,
            mimeType: "application/pdf",
            notes: "read later",
          },
          idempotencyKey: "upload-1",
        });
        expect(answer.status).toBe(200);
        const [card] = documents(world, vault.cards);
        expect(answer.body).toEqual({
          appUrl: expect.stringContaining(card?._id as string),
          cardId: card?._id,
          status: "created",
        });
        expect(card).toMatchObject({ type: "document", notes: "read later" });
        const replay = yield* writeV1(world, "createCard", {
          body: {
            fileKey: pending,
            fileName: "paper.pdf",
            fileSize: 2048,
            mimeType: "application/pdf",
            notes: "read later",
          },
          idempotencyKey: "upload-1",
        });
        expect(replay.body).toEqual(answer.body);
        expect(documents(world, vault.cards)).toHaveLength(1);
      })
  );

  it.live("POST /v1/cards keeps the file facts the uploader measured", () =>
    Effect.gen(function* () {
      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        destinationKey,
        sourceEtag: "source",
        storedEtag: "stored",
        storedFileSize: 4096,
        storedMimeType: "video/mp4",
      });
      const answer = yield* writeV1(world, "createCard", {
        body: {
          fileKey: `${PENDING}file/abc-clip.mp4`,
          fileName: "clip.mp4",
          fileSize: 4096,
          mimeType: "video/mp4",
          fileFacts: {
            duration: 12.5,
            height: 720,
            recordingTimestamp: 1_700_000_000_000,
            width: 1280,
          },
        },
      });
      expect(answer.body).toMatchObject({ status: "created" });
      const [card] = documents(world, vault.cards);
      expect(card?.fileMetadata).toMatchObject({
        duration: 12.5,
        height: 720,
        recordingTimestamp: 1_700_000_000_000,
        width: 1280,
      });
      for (const body of [
        {
          fileKey: `${PENDING}file/abc-clip.mp4`,
          fileName: "clip.mp4",
          mimeType: "video/mp4",
          fileFacts: { width: -1 },
        },
        {
          fileKey: `${PENDING}file/abc-clip.mp4`,
          fileName: "clip.mp4",
          mimeType: "video/mp4",
          fileFacts: { fps: 30 },
        },
        { content: "a note", fileFacts: { width: 10 } },
      ]) {
        const refused = yield* writeV1(world, "createCard", { body });
        expect(refused.status).toBe(400);
        expect(refused.body.code).toBe("INVALID_INPUT");
      }
    })
  );
});

describe("an upload that says what card it becomes", () => {
  const PAPER = {
    fileName: "paper.pdf",
    fileSize: 2048,
    mimeType: "application/pdf",
  };
  const start = (card: Record<string, unknown>, file = PAPER) =>
    writeV1(world, "createUpload", { body: { ...file, card } });
  const finish = (key: string) =>
    finishPendingUpload(backgroundFor(world, core), key);
  const cards = () => documents(world, vault.cards);
  const createCard = (fileKey: string) =>
    writeV1(world, "createCard", {
      body: { ...PAPER, fileKey, notes: "from the app" },
    });
  /** What the vault's alarm does next, once a landed file has its card. */
  const storeFiles = () => outboxFlush(backgroundFor(world, core));
  const PHOTO = {
    fileName: "photo.jpg",
    fileSize: 2048,
    mimeType: "image/jpeg",
  };
  const decodedAs = (decodedFormat: string) => {
    core.answers["finalize-image-upload"] = ({ destinationKey }) => ({
      decodedFormat,
      destinationKey,
      height: 300,
      sourceEtag: "source",
      storedEtag: "stored",
      storedFileSize: 2048,
      storedMimeType: decodedFormat,
      width: 400,
    });
  };

  it.live("makes the card when the file lands, with no call from the app", () =>
    Effect.gen(function* () {
      const upload = yield* start({ notes: "read later", tags: ["reading"] });
      expect(upload.status).toBe(200);
      expect(upload.body.cardId).toBeUndefined();
      expect(new URL(upload.body.uploadUrl).searchParams.get("card")).toBe(
        TEAK_USER
      );
      expect(cards()).toEqual([]);
      const finished = yield* finish(upload.body.fileKey);
      expect(finished).toEqual({
        cardId: cards()[0]?._id as string,
        outcome: "made",
      });
      expect(cards()).toEqual([
        expect.objectContaining({
          metadataTitle: "paper.pdf",
          notes: "read later",
          tags: ["reading"],
          type: "document",
        }),
      ]);
      // The upload is answered before its file is checked and stored.
      expect(cards()[0]?.fileKey).toBeUndefined();
      expect(core.calls).toEqual([]);
      expect(deletedKeys()).toEqual([]);

      yield* storeFiles();
      expect(cards()[0]?.fileKey).toStartWith(`${PREFIX}stored/file/`);
      expect(outbox().map((row) => row.kind)).toContain("cardProcessing");
      expect(deletedKeys()).toEqual([upload.body.fileKey]);
    })
  );

  it.live("gives the card its picture's size, type and name once read", () =>
    Effect.gen(function* () {
      decodedAs("image/gif");
      const { body } = yield* start(
        { fileFacts: { height: 1, width: 1 } },
        PHOTO
      );
      yield* finish(body.fileKey);
      expect(cards()[0]).toMatchObject({
        metadataTitle: "photo.jpg",
        type: "image",
      });
      yield* storeFiles();
      expect(cards()).toEqual([
        expect.objectContaining({
          fileMetadata: expect.objectContaining({
            fileName: "photo.gif",
            height: 300,
            mimeType: "image/gif",
            width: 400,
          }),
          metadataTitle: "photo.gif",
          type: "video",
        }),
      ]);
    })
  );

  it.live("marks a card whose file can't be read, and keeps it so", () =>
    Effect.gen(function* () {
      core.answers["finalize-image-upload"] = { fail: "UNSUPPORTED" };
      const { body } = yield* start({}, PHOTO);
      const { cardId } = yield* finish(body.fileKey);
      yield* storeFiles();
      const [card] = cards();
      expect(card?.fileKey).toBeUndefined();
      expect(card?.processingStatus).toMatchObject({
        metadata: { error: "file_unreadable", status: "failed" },
        renderables: { error: "file_unreadable", status: "failed" },
      });
      expect(deletedKeys()).toEqual([body.fileKey]);
      expect(outbox().map((row) => row.kind)).not.toContain("cardProcessing");

      expect(yield* finish(body.fileKey)).toEqual({ cardId, outcome: "made" });
      const refresh = yield* writeV1(world, "refreshCard", {
        params: { cardId: cardId as string },
      });
      expect(refresh.status).toBe(409);
      expect(cards()).toEqual([card]);
    })
  );

  it.live("tries again when a file couldn't be stored for now", () =>
    Effect.gen(function* () {
      const answer = core.answers["finalize-upload"];
      core.answers["finalize-upload"] = { fail: "INTERNAL" };
      const { body } = yield* start({});
      const { cardId } = yield* finish(body.fileKey);
      yield* storeFiles();
      const [row] = outbox().filter(({ kind }) => kind === "storeCardFile");
      expect(row).toMatchObject({ attempts: 1, state: "pending" });
      expect(cards()[0]?.processingStatus).toMatchObject({
        renderables: { status: "pending" },
      });
      // Asked for again meanwhile, the card is named and its file kept.
      expect(yield* finish(body.fileKey)).toEqual({ cardId, outcome: "made" });
      expect((yield* createCard(body.fileKey)).body.cardId).toBe(cardId);
      expect(deletedKeys()).toEqual([]);

      core.answers["finalize-upload"] = answer;
      yield* storeCardFile(backgroundFor(world, core), {
        cardId: cardId as string,
        sourceKey: body.fileKey,
      });
      expect(cards()[0]?.fileKey).toStartWith(`${PREFIX}stored/file/`);
      expect(deletedKeys()).toEqual([body.fileKey]);
    })
  );

  it.live("stores nothing for a card deleted before its file was read", () =>
    Effect.gen(function* () {
      const { body } = yield* start({});
      const { cardId } = yield* finish(body.fileKey);
      yield* backgroundFor(world, core).writing((ctx) =>
        ctx.docs.delete(vault.cards, cardId as string)
      );
      yield* storeFiles();
      expect(core.calls).toEqual([]);
      expect(deletedKeys()).toEqual([body.fileKey]);
    })
  );

  it.live("a note's card waits for its text", () =>
    Effect.gen(function* () {
      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        content: "# Hello",
        destinationKey,
        sourceEtag: "source",
        storedEtag: "stored",
        storedFileSize: 7,
        storedMimeType: "text/markdown",
      });
      const { body } = yield* start(
        {},
        { fileName: "note.md", fileSize: 7, mimeType: "text/markdown" }
      );
      yield* finish(body.fileKey);
      expect(cards()).toEqual([
        expect.objectContaining({
          content: "# Hello",
          fileKey: expect.any(String),
          type: "text",
        }),
      ]);
    })
  );

  it.live("makes one card when the app and the backend both finish it", () =>
    Effect.gen(function* () {
      const { body } = yield* start({});
      const finished = yield* finish(body.fileKey);
      const fromApp = yield* createCard(body.fileKey);
      expect(fromApp.body).toMatchObject({
        cardId: finished.cardId,
        status: "created",
      });
      expect((yield* finish(body.fileKey)).cardId).toBe(finished.cardId);
      expect(cards()).toHaveLength(1);
    })
  );

  it.live("makes one card when both finish it at the same moment", () =>
    Effect.gen(function* () {
      const { body } = yield* start({});
      const [first, second, app] = yield* Effect.all(
        [finish(body.fileKey), finish(body.fileKey), createCard(body.fileKey)],
        { concurrency: "unbounded" }
      );
      expect(cards()).toHaveLength(1);
      const cardId = cards()[0]?._id;
      expect([first.cardId, second.cardId, app.body.cardId]).toEqual([
        cardId,
        cardId,
        cardId,
      ]);
      // The copies nobody used are deleted, never the card's own file.
      const dropped = core.calls
        .filter((call) => call.op === "delete-object")
        .map((call) => (call.params as { key: string }).key);
      expect(dropped).not.toContain(cards()[0]?.fileKey);
    })
  );

  it.live("answers the made card even once the uploaded file is gone", () =>
    Effect.gen(function* () {
      const { body } = yield* start({});
      const { cardId } = yield* finish(body.fileKey);
      core.answers["finalize-upload"] = { fail: "NOT_FOUND" };
      expect(yield* finish(body.fileKey)).toEqual({ cardId, outcome: "made" });
    })
  );

  it.live("a save tried again gets the same upload, then its card", () =>
    Effect.gen(function* () {
      const card = { saveId: "save-1" };
      const first = yield* start(card);
      const again = yield* start(card);
      expect(again.body.fileKey).toBe(first.body.fileKey);
      const { cardId } = yield* finish(first.body.fileKey);
      const late = yield* start(card);
      expect(late.body).toMatchObject({
        appUrl: expect.stringContaining(cardId as string),
        cardId,
        fileKey: first.body.fileKey,
      });
      const other = yield* start(card, { ...PAPER, fileSize: 4096 });
      expect(other.status).toBe(409);
      expect(other.body.code).toBe("CONFLICT");
      expect((yield* start({ saveId: "save-2" })).body.fileKey).not.toBe(
        first.body.fileKey
      );
    })
  );

  it.live("leaves an upload without a card alone", () =>
    Effect.gen(function* () {
      const plain = yield* writeV1(world, "createUpload", { body: PAPER });
      expect(new URL(plain.body.uploadUrl).searchParams.get("card")).toBeNull();
      expect(yield* finish(plain.body.fileKey)).toEqual({ outcome: "none" });
      expect(cards()).toEqual([]);
    })
  );

  it.live("looks for the upload's card in the vault alone, never in D1", () =>
    Effect.gen(function* () {
      const { body } = yield* start({});
      const { cardId } = yield* finish(body.fileKey);
      const bg = backgroundFor(world, core);
      const global = new Proxy(bg.stores.global, {
        get: () => {
          throw new Error("D1 was read");
        },
      });
      const vaultOnly = { ...bg, stores: { ...bg.stores, global } };
      expect(yield* finishPendingUpload(vaultOnly, "no-such-upload")).toEqual({
        outcome: "none",
      });
      expect(
        (yield* pendingCardNow(vaultOnly, body.fileKey))?.cardId as string
      ).toBe(cardId as string);
    })
  );

  it.live("refuses a card the file can't be, before anything is sent", () =>
    Effect.gen(function* () {
      for (const card of [
        { cardType: "image" },
        { saveId: "" },
        { saveId: "x".repeat(101) },
        { tags: "reading" },
        { tags: ["t".repeat(500)] },
        { fileFacts: { fps: 30 } },
        { url: "https://example.com" },
        "yes",
      ]) {
        const refused = yield* writeV1(world, "createUpload", {
          body: { ...PAPER, card },
        });
        expect(refused.status).toBe(400);
      }
      expect(documents(world, vault.pendingFileCards)).toEqual([]);
    })
  );

  it.live("a large file's card is made as its upload finishes", () =>
    Effect.gen(function* () {
      const session = testSession(TEAK_USER);
      const file = {
        fileName: "talk.mp4",
        fileSize: MULTIPART_PART_SIZE + 100,
        fileType: "video/mp4",
        fileLastModified: 1_700_000_000_000,
      };
      core.answers["finalize-upload"] = ({ destinationKey }) => ({
        destinationKey,
        sourceEtag: "joined",
        storedEtag: "stored",
        storedFileSize: file.fileSize,
        storedMimeType: "video/mp4",
      });
      const prepare = (card: Record<string, unknown>) =>
        writeV1(world, "prepareMultipartUpload", {
          session,
          body: { ...file, card },
        });
      yield* prepare({ notes: "first try", saveId: "talk" });
      const prepared = yield* prepare({ notes: "a talk", saveId: "talk" });
      const { sessionId } = prepared.body;
      expect(prepared.body.partUrls).toHaveLength(2);
      for (const [partNumber, size] of [
        [1, MULTIPART_PART_SIZE],
        [2, 100],
      ] as const) {
        yield* writeV1(world, "recordMultipartPart", {
          session,
          params: { sessionId },
          body: { partNumber, etag: `"e${partNumber}"`, size },
        });
      }
      const completed = yield* writeV1(world, "completeMultipartUpload", {
        session,
        params: { sessionId },
      });
      expect(cards()).toEqual([
        expect.objectContaining({ notes: "a talk", type: "video" }),
      ]);
      const cardId = cards()[0]?._id as string;
      expect(completed.body).toMatchObject({
        appUrl: expect.stringContaining(cardId),
        cardId,
      });
      const again = yield* prepare({ saveId: "talk" });
      expect(again.body).toMatchObject({ cardId, partUrls: [] });
    })
  );

  it.live("forgets an upload's card after a week", () =>
    Effect.gen(function* () {
      yield* start({});
      const [row] = documents(world, vault.pendingFileCards);
      expect(row?.expiresAt).toBe(
        (row?.createdAt as number) + 7 * 24 * 60 * 60 * 1000
      );
      yield* world.put("pendingFileCards", [
        doc("pendingFileCards", {
          card: {},
          createdAt: 1,
          expiresAt: 2,
          fileName: "old.pdf",
          fileSize: 1,
          fileType: "application/pdf",
          source: "web",
          sourceKey: `${PENDING}file/old.pdf`,
        }),
      ]);
      yield* expiredUploadSessionsCleanup(backgroundFor(world, core));
      expect(
        documents(world, vault.pendingFileCards).map((kept) => kept._id)
      ).toEqual([row?._id]);
    })
  );
});
