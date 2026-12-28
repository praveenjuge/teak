import { afterEach, beforeEach, describe, expect, mock } from "bun:test";
import {
  configureAnalytics,
  resetAnalytics,
} from "@teak/shared/telemetry/analytics";
import { configureClientTelemetry } from "@teak/shared/telemetry/clientTelemetry";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  MAX_FILE_SIZE,
} from "@teak/shared/constants";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import { makeFileUploads } from "../fileUploads";
import type { FileUploadDependencies } from "../uploadFile";
import {
  englishUploadTranslators,
  mockFetch,
  viaPromises,
} from "./fileUploads.testSupport";

describe("makeFileUploads", () => {
  const mockUploadAndCreateCard = mock();
  const mockFinalizeUploadedCard = mock();
  const mockCardMade = mock();
  const mockOnProgress = mock((_percent: number) => Effect.void);
  const mockCaptureException = mock();
  const mockCaptureEvent = mock();

  const dependencies: FileUploadDependencies = viaPromises({
    cardMade: mockCardMade,
    uploadAndCreateCard: mockUploadAndCreateCard,
    finalizeUploadedCard: mockFinalizeUploadedCard,
  });

  beforeEach(() => {
    mockUploadAndCreateCard.mockReset();
    mockFinalizeUploadedCard.mockReset();
    mockCardMade.mockReset();
    mockOnProgress.mockClear();
    mockFetch.mockReset();
    mockCaptureException.mockReset();
    configureClientTelemetry({ captureException: mockCaptureException });
    mockCaptureEvent.mockReset();
    configureAnalytics({ capture: mockCaptureEvent });
  });

  afterEach(resetAnalytics);

  const uploads = makeFileUploads(dependencies, englishUploadTranslators);

  describe("uploadFile - validation", () => {
    it.live("validates file size exceeds limit", () =>
      Effect.gen(function* () {
        const file = {
          size: MAX_FILE_SIZE + 1,
          name: "large.png",
          type: "image/png",
        } as any;
        const result = yield* uploads.uploadFile(file);
        expect(result.success).toBe(false);
        expect((result as any).errorCode).toBe(CARD_ERROR_CODES.FILE_TOO_LARGE);
        expect((result as any).error).toBe(CARD_ERROR_MESSAGES.FILE_TOO_LARGE);
        expect(mockCaptureException).not.toHaveBeenCalled();
      })
    );

    it.live("validates unsupported file type", () =>
      Effect.gen(function* () {
        const file = {
          size: 100,
          name: "unknown.xyz",
          type: "application/unknown",
        } as any;
        const result = yield* uploads.uploadFile(file);
        expect(result.success).toBe(false);
        expect((result as any).errorCode).toBe(
          CARD_ERROR_CODES.UNSUPPORTED_TYPE
        );
        expect(mockCaptureException).not.toHaveBeenCalled();
        expect(mockCaptureEvent).toHaveBeenCalledWith(
          "file_upload_failed",
          expect.objectContaining({
            error_code: CARD_ERROR_CODES.UNSUPPORTED_TYPE,
          })
        );
      })
    );

    it.live("rejects files without mime type", () =>
      Effect.gen(function* () {
        const file = { size: 100, name: "notype", type: undefined } as any;
        const result = yield* uploads.uploadFile(file);
        expect(result.success).toBe(false);
      })
    );
  });

  describe("uploadFile - successful flow", () => {
    it.live("completes full upload successfully for image", () =>
      Effect.gen(function* () {
        const file = { size: 100, name: "test.png", type: "image/png" } as any;

        mockUploadAndCreateCard.mockResolvedValue({
          success: true,
          uploadUrl: "https://upload",
          uploadKey: "store_1",
        });
        mockFetch.mockResolvedValue({
          headers: new Headers({ ETag: '"browser-etag"' }),
          ok: true,
          json: () => Promise.resolve({ storageId: "store_1" }),
        });
        mockFinalizeUploadedCard.mockResolvedValue({
          success: true,
          cardId: "card_1",
        });

        const result = yield* uploads.uploadFile(file);

        expect(mockUploadAndCreateCard).toHaveBeenCalled();
        const [url, init] = mockFetch.mock.calls[0] ?? [];
        expect(String(url)).toBe("https://upload/");
        expect(init).toMatchObject({ method: "PUT" });
        expect(mockFinalizeUploadedCard).toHaveBeenCalledWith(
          expect.objectContaining({
            fileEtag: '"browser-etag"',
            fileKey: "store_1",
          })
        );
        expect(result.success).toBe(true);
        expect((result as any).cardId).toBe("card_1");
      })
    );
  });

  describe("uploadFile - a card Teak made", () => {
    const signed = {
      success: true,
      uploadKey: "store_1",
      uploadUrl: "https://upload",
    };

    it.live("takes the card the upload's answer names", () =>
      Effect.gen(function* () {
        mockUploadAndCreateCard.mockResolvedValue(signed);
        mockFetch.mockImplementation(() =>
          Response.json({ data: { cardId: "card_made" }, ok: true })
        );
        const file = new File(["x"], "photo.png", { type: "image/png" });

        expect(
          yield* uploads.uploadFile(file, { recordingTimestamp: 7 })
        ).toEqual({ cardId: "card_made", success: true });
        expect(mockUploadAndCreateCard).toHaveBeenCalledWith({
          card: {
            cardType: "image",
            fileFacts: { recordingTimestamp: 7 },
            saveId: expect.any(String),
          },
          fileName: "photo.png",
          fileSize: 1,
          fileType: "image/png",
        });
        expect(mockCardMade).toHaveBeenCalledWith("card_made");
        expect(mockFinalizeUploadedCard).not.toHaveBeenCalled();
      })
    );

    it.live("sends a file again under the same id, and takes its card", () =>
      Effect.gen(function* () {
        const file = new File(["x"], "photo.png", { type: "image/png" });
        mockUploadAndCreateCard.mockResolvedValue(signed);
        mockFetch.mockResolvedValue({ status: 403 });
        expect((yield* uploads.uploadFile(file)).success).toBe(false);

        mockUploadAndCreateCard.mockResolvedValue({
          ...signed,
          cardId: "card_made",
        });
        expect(yield* uploads.uploadFile(file)).toEqual({
          cardId: "card_made",
          success: true,
        });
        const [first, again] = mockUploadAndCreateCard.mock.calls.map(
          ([args]) => args.card.saveId
        );
        expect(again).toBe(first);
        expect(mockFetch).toHaveBeenCalledTimes(1);
      })
    );
  });

  describe("uploadFile - error handling", () => {
    it.live(
      "retries transient storage failures before finalizing the card",
      () =>
        Effect.gen(function* () {
          const file = {
            size: 100,
            name: "test.png",
            type: "image/png",
          } as any;
          mockUploadAndCreateCard.mockResolvedValue({
            success: true,
            uploadUrl: "https://upload",
            uploadKey: "store_1",
          });
          mockFetch
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValueOnce({ ok: true, status: 200 });
          mockFinalizeUploadedCard.mockResolvedValue({
            success: true,
            cardId: "card_1",
          });

          const result = yield* uploads.uploadFile(file);

          expect(result.success).toBe(true);
          expect(mockFetch).toHaveBeenCalledTimes(2);
          expect(mockFinalizeUploadedCard).toHaveBeenCalledWith(
            expect.objectContaining({ fileKey: "store_1" })
          );
          expect(mockCaptureException).not.toHaveBeenCalled();
        })
    );

    it.live("interrupting stops sleeping retries", () =>
      Effect.gen(function* () {
        const file = { size: 100, name: "test.png", type: "image/png" } as any;

        mockUploadAndCreateCard.mockResolvedValue({
          success: true,
          uploadUrl: "https://upload",
          uploadKey: "store_1",
        });
        mockFetch.mockResolvedValue({ ok: false, status: 503 });

        const upload = Effect.runFork(uploads.uploadFile(file));
        yield* Effect.sleep(50);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        yield* Fiber.interrupt(upload);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(mockFinalizeUploadedCard).not.toHaveBeenCalled();
        expect(mockCaptureException).not.toHaveBeenCalled();
      })
    );

    it.live(
      "treats non-Error AbortError fetch rejections as cancellations",
      () =>
        Effect.gen(function* () {
          const file = {
            size: 100,
            name: "test.png",
            type: "image/png",
          } as any;
          mockUploadAndCreateCard.mockResolvedValue({
            success: true,
            uploadUrl: "https://upload",
            uploadKey: "store_1",
          });
          mockFetch
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockResolvedValueOnce({ ok: false, status: 503 })
            .mockRejectedValueOnce({ name: "AbortError" });

          const result = yield* uploads.uploadFile(file);

          expect(result.success).toBe(false);
          expect((result as any).error).toBe("Upload cancelled");
          expect(mockFetch).toHaveBeenCalledTimes(3);
          expect(mockFinalizeUploadedCard).not.toHaveBeenCalled();
          expect(mockCaptureException).not.toHaveBeenCalled();
        })
    );

    it.live("interrupting while the card is made reports nothing", () =>
      Effect.gen(function* () {
        const file = { size: 100, name: "test.png", type: "image/png" } as any;
        let resolveFinalize: (result: {
          cardId: string;
          success: boolean;
        }) => void;

        mockUploadAndCreateCard.mockResolvedValue({
          success: true,
          uploadUrl: "https://upload",
          uploadKey: "store_1",
        });
        mockFetch.mockResolvedValue({ ok: true, status: 200 });
        mockFinalizeUploadedCard.mockImplementation(
          () =>
            new Promise((resolve) => {
              resolveFinalize = resolve;
            })
        );

        const upload = Effect.runFork(
          uploads.uploadFile(file, { onProgress: mockOnProgress })
        );
        yield* Effect.sleep(50);
        expect(mockFinalizeUploadedCard).toHaveBeenCalled();

        const stopped = Effect.runPromise(Fiber.interrupt(upload));
        resolveFinalize!({ success: true, cardId: "card_1" });
        yield* Effect.promise(() => stopped);

        expect(mockCaptureException).not.toHaveBeenCalled();
        expect(mockOnProgress).not.toHaveBeenCalledWith(100);
      })
    );

    it.live("does not retry non-transient storage failures", () =>
      Effect.gen(function* () {
        const file = { size: 100, name: "test.png", type: "image/png" } as any;
        mockUploadAndCreateCard.mockResolvedValue({
          success: true,
          uploadUrl: "https://upload",
          uploadKey: "store_1",
        });
        mockFetch.mockResolvedValue({ ok: false, status: 403 });

        const result = yield* uploads.uploadFile(file);

        expect(result.success).toBe(false);
        expect((result as any).error).toContain(
          "Upload failed with status 403"
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
      })
    );
  });

  describe("uploadMultipleFiles", () => {
    it.live("stops a batch once the account is out of cards", () =>
      Effect.gen(function* () {
        const files = [
          { size: 100, name: "1.png", type: "image/png" },
          { size: 100, name: "2.png", type: "image/png" },
          { size: 100, name: "3.png", type: "image/png" },
          { size: 100, name: "4.png", type: "image/png" },
          { size: 100, name: "5.png", type: "image/png" },
        ] as any;
        mockUploadAndCreateCard.mockResolvedValue({
          success: false,
          error: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
          errorCode: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
        });

        const results = yield* uploads.uploadFiles(files);

        // Only the three already on their way.
        expect(mockUploadAndCreateCard).toHaveBeenCalledTimes(3);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(results.map((result) => result.file)).toEqual([
          "1.png",
          "2.png",
          "3.png",
          "4.png",
          "5.png",
        ]);
        for (const result of results) {
          expect(result).toMatchObject({
            success: false,
            errorCode: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
          });
        }
      })
    );

    it.live("interrupting ends every file left in a batch as cancelled", () =>
      Effect.gen(function* () {
        const files = [
          { size: 100, name: "1.png", type: "image/png" },
          { size: 100, name: "2.png", type: "image/png" },
          { size: 100, name: "3.png", type: "image/png" },
          { size: 100, name: "4.png", type: "image/png" },
        ] as any;
        mockUploadAndCreateCard.mockResolvedValue({
          success: true,
          uploadUrl: "https://upload",
          uploadKey: "store_1",
        });
        mockFetch.mockImplementation(
          (_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener("abort", () =>
                reject({ name: "AbortError" })
              );
            })
        );

        const ended: unknown[] = [];
        const upload = Effect.runFork(
          uploads.uploadFiles(files, {
            ended: (file, result) =>
              Effect.sync(() => {
                ended.push({ file: file.name, ...result });
              }),
            progress: () => Effect.void,
          })
        );
        yield* Effect.sleep(50);
        yield* Fiber.interrupt(upload);

        expect(mockUploadAndCreateCard).toHaveBeenCalledTimes(3);
        expect(ended).toEqual(
          ["1.png", "2.png", "3.png", "4.png"].map((name) => ({
            error: "Upload cancelled",
            file: name,
            success: false,
          }))
        );
      })
    );

    it.live("sends three files at a time and answers in their order", () =>
      Effect.gen(function* () {
        const files = ["1", "2", "3", "4", "5"].map((name) => ({
          name: `${name}.png`,
          size: 100,
          type: "image/png",
        })) as any;
        let sending = 0;
        let most = 0;
        mockUploadAndCreateCard.mockImplementation(
          async ({ fileName }: { fileName: string }) => {
            sending += 1;
            most = Math.max(most, sending);
            // The first takes longest, so the others end before it.
            await Bun.sleep(fileName === "1.png" ? 40 : 5);
            sending -= 1;
            return { success: false, error: fileName };
          }
        );

        const ended: string[] = [];
        const results = yield* uploads.uploadFiles(files, {
          ended: ({ name }) => Effect.sync(() => ended.push(name)),
          progress: () => Effect.void,
        });

        expect(most).toBe(3);
        expect(ended.at(0)).not.toBe("1.png");
        expect(ended.toSorted()).toEqual(files.map((file: File) => file.name));
        expect(results.map((result) => result.file)).toEqual(
          files.map((file: File) => file.name)
        );
      })
    );

    it.live("handles partial failures in batch upload", () =>
      Effect.gen(function* () {
        const files = [
          { size: 100, name: "1.png", type: "image/png" },
          { size: 100, name: "2.png", type: "image/png" },
        ] as any;

        mockUploadAndCreateCard
          .mockResolvedValueOnce({
            success: true,
            uploadKey: "store_1",
            uploadUrl: "https://upload",
          })
          .mockResolvedValueOnce({ success: false, error: "failed" });
        mockFetch.mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ storageId: "store_1" }),
        });
        mockFinalizeUploadedCard.mockResolvedValue({
          success: true,
          cardId: "card_1",
        });

        const results = yield* uploads.uploadFiles(files);

        expect(results[0].success).toBe(true);
        expect(results[1].success).toBe(false);
      })
    );
  });
});
