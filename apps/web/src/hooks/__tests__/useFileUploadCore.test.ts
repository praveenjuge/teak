import { beforeEach, describe, expect, mock, test } from "bun:test";
import { configureClientTelemetry } from "@teak/shared/clientTelemetry";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
  MAX_FILE_SIZE,
  MAX_FILES_PER_UPLOAD,
} from "@teak/shared/constants";
import { Effect } from "effect";
import {
  type FileUploadDependencies,
  useFileUploadCore,
} from "../useFileUploadCore";
import {
  englishUploadTranslators,
  mockFetch,
  mockSetState,
  mockUseEffectCleanups,
  viaPromises,
} from "./useFileUploadCore.testSupport";

describe("useFileUploadCore", () => {
  const mockUploadAndCreateCard = mock();
  const mockFinalizeUploadedCard = mock();
  const mockOnSuccess = mock();
  const mockOnError = mock();
  const mockOnProgress = mock();
  const mockCaptureException = mock();

  const dependencies: FileUploadDependencies = viaPromises({
    uploadAndCreateCard: mockUploadAndCreateCard,
    finalizeUploadedCard: mockFinalizeUploadedCard,
  });
  const config = {
    onSuccess: mockOnSuccess,
    onError: mockOnError,
    onProgress: mockOnProgress,
  };

  beforeEach(() => {
    mockUploadAndCreateCard.mockReset();
    mockFinalizeUploadedCard.mockReset();
    mockOnSuccess.mockReset();
    mockOnError.mockReset();
    mockOnProgress.mockReset();
    mockSetState.mockReset();
    mockFetch.mockReset();
    mockCaptureException.mockReset();
    mockUseEffectCleanups.length = 0;
    configureClientTelemetry({ captureException: mockCaptureException });
  });

  const hook = useFileUploadCore(
    dependencies,
    config,
    englishUploadTranslators
  );

  describe("uploadFile - validation", () => {
    test("validates file size exceeds limit", async () => {
      const file = {
        size: MAX_FILE_SIZE + 1,
        name: "large.png",
        type: "image/png",
      } as any;
      const result = await Effect.runPromise(hook.uploadFile(file));
      expect(result.success).toBe(false);
      expect((result as any).errorCode).toBe(CARD_ERROR_CODES.FILE_TOO_LARGE);
      expect((result as any).error).toBe(CARD_ERROR_MESSAGES.FILE_TOO_LARGE);
      expect(mockCaptureException).not.toHaveBeenCalled();
    });

    test("validates unsupported file type", async () => {
      const file = {
        size: 100,
        name: "unknown.xyz",
        type: "application/unknown",
      } as any;
      const result = await Effect.runPromise(hook.uploadFile(file));
      expect(result.success).toBe(false);
      expect((result as any).errorCode).toBe(CARD_ERROR_CODES.UNSUPPORTED_TYPE);
    });

    test("rejects files without mime type", async () => {
      const file = { size: 100, name: "notype", type: undefined } as any;
      const result = await Effect.runPromise(hook.uploadFile(file));
      expect(result.success).toBe(false);
    });
  });

  describe("uploadFile - successful flow", () => {
    test("completes full upload successfully for image", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;

      mockUploadAndCreateCard.mockResolvedValue({
        success: true,
        uploadUrl: "https://upload",
        uploadKey: "store_1",
      });
      mockFetch.mockResolvedValue({
        headers: new Headers({ ETag: '"browser-etag"' }),
        ok: true,
        json: async () => ({ storageId: "store_1" }),
      });
      mockFinalizeUploadedCard.mockResolvedValue({
        success: true,
        cardId: "card_1",
      });

      const result = await Effect.runPromise(hook.uploadFile(file));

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
      expect(mockOnSuccess).toHaveBeenCalledWith("card_1");
      expect(result.success).toBe(true);
      expect((result as any).cardId).toBe("card_1");
    });
  });

  describe("uploadFile - error handling", () => {
    test("retries transient storage failures before finalizing the card", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;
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

      const result = await Effect.runPromise(hook.uploadFile(file));

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFinalizeUploadedCard).toHaveBeenCalledWith(
        expect.objectContaining({ fileKey: "store_1" })
      );
      expect(mockCaptureException).not.toHaveBeenCalled();
    });

    test("cancels sleeping retries after unmount", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;
      const localHook = useFileUploadCore(
        dependencies,
        config,
        englishUploadTranslators
      );

      mockUploadAndCreateCard.mockResolvedValue({
        success: true,
        uploadUrl: "https://upload",
        uploadKey: "store_1",
      });
      mockFetch.mockResolvedValue({ ok: false, status: 503 });

      const resultPromise = Effect.runPromise(localHook.uploadFile(file));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockFetch).toHaveBeenCalledTimes(1);

      mockUseEffectCleanups.at(-1)?.();
      const result = await resultPromise;

      expect(result.success).toBe(false);
      expect((result as any).error).toBe("Upload cancelled");
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFinalizeUploadedCard).not.toHaveBeenCalled();
      expect(mockOnSuccess).not.toHaveBeenCalled();
      expect(mockOnError).not.toHaveBeenCalled();
      expect(mockCaptureException).not.toHaveBeenCalled();
      expect(mockSetState).toHaveBeenCalledWith(false);
      expect(mockSetState).toHaveBeenCalledWith(0);
    });

    test("treats non-Error AbortError fetch rejections as cancellations", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;
      mockUploadAndCreateCard.mockResolvedValue({
        success: true,
        uploadUrl: "https://upload",
        uploadKey: "store_1",
      });
      mockFetch
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockResolvedValueOnce({ ok: false, status: 503 })
        .mockRejectedValueOnce({ name: "AbortError" });

      const result = await Effect.runPromise(hook.uploadFile(file));

      expect(result.success).toBe(false);
      expect((result as any).error).toBe("Upload cancelled");
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(mockFinalizeUploadedCard).not.toHaveBeenCalled();
      expect(mockOnError).not.toHaveBeenCalled();
      expect(mockCaptureException).not.toHaveBeenCalled();
    });

    test("does not finish browser uploads after finalize is aborted", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;
      const localHook = useFileUploadCore(
        dependencies,
        config,
        englishUploadTranslators
      );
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

      const resultPromise = Effect.runPromise(localHook.uploadFile(file));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(mockFinalizeUploadedCard).toHaveBeenCalled();

      mockUseEffectCleanups.at(-1)?.();
      resolveFinalize!({ success: true, cardId: "card_1" });
      const result = await resultPromise;

      expect(result.success).toBe(false);
      expect((result as any).error).toBe("Upload cancelled");
      expect(mockOnSuccess).not.toHaveBeenCalled();
      expect(mockOnError).not.toHaveBeenCalled();
      expect(mockCaptureException).not.toHaveBeenCalled();
      expect(mockOnProgress).not.toHaveBeenCalledWith(100);
    });

    test("does not retry non-transient storage failures", async () => {
      const file = { size: 100, name: "test.png", type: "image/png" } as any;
      mockUploadAndCreateCard.mockResolvedValue({
        success: true,
        uploadUrl: "https://upload",
        uploadKey: "store_1",
      });
      mockFetch.mockResolvedValue({ ok: false, status: 403 });

      const result = await Effect.runPromise(hook.uploadFile(file));

      expect(result.success).toBe(false);
      expect((result as any).error).toContain("Upload failed with status 403");
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("uploadMultipleFiles", () => {
    test("validates file count exceeds limit", async () => {
      const files = new Array(MAX_FILES_PER_UPLOAD + 1).fill({
        size: 100,
        name: "test.png",
        type: "image/png",
      }) as any;
      const results = await Effect.runPromise(hook.uploadMultipleFiles(files));
      expect(results[0]).toMatchObject({
        success: false,
        errorCode: CARD_ERROR_CODES.TOO_MANY_FILES,
      });
    });

    test("stops a batch once the account is out of cards", async () => {
      const files = [
        { size: 100, name: "1.png", type: "image/png" },
        { size: 100, name: "2.png", type: "image/png" },
        { size: 100, name: "3.png", type: "image/png" },
      ] as any;
      mockUploadAndCreateCard.mockResolvedValue({
        success: false,
        error: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
        errorCode: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
      });

      const results = await Effect.runPromise(hook.uploadMultipleFiles(files));

      expect(mockUploadAndCreateCard).toHaveBeenCalledTimes(1);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(results.map((result) => result.file)).toEqual([
        "1.png",
        "2.png",
        "3.png",
      ]);
      for (const result of results) {
        expect(result).toMatchObject({
          success: false,
          errorCode: CARD_ERROR_CODES.CARD_LIMIT_REACHED,
        });
      }
    });

    test("cancels the rest of a batch on unmount", async () => {
      const files = [
        { size: 100, name: "1.png", type: "image/png" },
        { size: 100, name: "2.png", type: "image/png" },
      ] as any;
      const localHook = useFileUploadCore(
        dependencies,
        config,
        englishUploadTranslators
      );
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

      const resultsPromise = Effect.runPromise(
        localHook.uploadMultipleFiles(files)
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      mockUseEffectCleanups.at(-1)?.();
      const results = await resultsPromise;

      expect(mockUploadAndCreateCard).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        { file: "1.png", success: false, error: "Upload cancelled" },
        { file: "2.png", success: false, error: "Upload cancelled" },
      ]);
    });

    test("handles partial failures in batch upload", async () => {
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
        json: async () => ({ storageId: "store_1" }),
      });
      mockFinalizeUploadedCard.mockResolvedValue({
        success: true,
        cardId: "card_1",
      });

      const results = await Effect.runPromise(hook.uploadMultipleFiles(files));

      expect(results[0].success).toBe(true);
      expect(results[1].success).toBe(false);
    });
  });
});
