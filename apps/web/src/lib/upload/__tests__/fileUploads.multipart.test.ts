import { beforeEach, describe, expect, mock } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { asFetch } from "@/__tests__/helpers/testDoubles";
import { refused } from "@/__tests__/helpers/v1Refusal";
import { makeFileUploads } from "../fileUploads";
import {
  answeringWith,
  englishUploadTranslators,
  mockFetch,
  viaPromises,
} from "./fileUploads.testSupport";

const uploadsWith = (dependencies: object) =>
  makeFileUploads(viaPromises(dependencies), englishUploadTranslators);

describe("file upload initialization and multipart flow", () => {
  const uploadAndCreateCard = mock();
  const finalizeUploadedCard = mock();

  beforeEach(() => {
    global.fetch = asFetch(answeringWith(mockFetch));
    uploadAndCreateCard.mockReset();
    finalizeUploadedCard.mockReset();
    mockFetch.mockReset();
  });

  it.live("uploads large files as recorded resumable parts", () =>
    Effect.gen(function* () {
      const prepareMultipartUpload = mock(() => ({
        partSize: 8 * 1024 * 1024,
        partUrls: [
          { partNumber: 1, uploadUrl: "https://upload/1" },
          { partNumber: 2, uploadUrl: "https://upload/2" },
        ],
        sessionId: "session-1",
        uploadedParts: [],
        uploadKey: "pending-large",
      }));
      const recordMultipartPart = mock(() => null);
      const completeMultipartUpload = mock(() => ({
        etag: '"complete-etag"',
        size: 9 * 1024 * 1024,
        uploadKey: "pending-large",
      }));
      const uploads = uploadsWith({
        completeMultipartUpload,
        finalizeUploadedCard,
        prepareMultipartUpload,
        recordMultipartPart,
        uploadAndCreateCard,
      });
      const file = new File([new Uint8Array(9 * 1024 * 1024)], "large.png", {
        lastModified: 123,
        type: "image/png",
      });
      mockFetch
        .mockResolvedValueOnce({
          headers: new Headers({ ETag: "etag-1" }),
          ok: true,
          status: 204,
        })
        .mockResolvedValueOnce({
          headers: new Headers({ ETag: "etag-2" }),
          ok: true,
          status: 204,
        });
      finalizeUploadedCard.mockResolvedValue({
        cardId: "card-large",
        success: true,
      });

      expect(yield* uploads.uploadFile(file)).toEqual({
        cardId: "card-large",
        success: true,
      });
      expect(uploadAndCreateCard).not.toHaveBeenCalled();
      expect(recordMultipartPart).toHaveBeenCalledTimes(2);
      expect(completeMultipartUpload).toHaveBeenCalledWith({
        sessionId: "session-1",
      });
      expect(finalizeUploadedCard).toHaveBeenCalledWith(
        expect.objectContaining({
          fileEtag: '"complete-etag"',
          fileKey: "pending-large",
        })
      );
    })
  );

  it.live("takes the card Teak made as the last part joined", () =>
    Effect.gen(function* () {
      const cardMade = mock();
      const prepareMultipartUpload = mock((_args: object) => ({
        partSize: 9 * 1024 * 1024,
        partUrls: [{ partNumber: 1, uploadUrl: "https://upload/1" }],
        sessionId: "session-1",
        uploadedParts: [],
        uploadKey: "pending-large",
      }));
      const uploads = uploadsWith({
        cardMade,
        completeMultipartUpload: () => ({
          cardId: "card-made",
          etag: '"complete-etag"',
          size: 9 * 1024 * 1024,
          uploadKey: "pending-large",
        }),
        finalizeUploadedCard,
        prepareMultipartUpload,
        recordMultipartPart: mock(() => null),
        uploadAndCreateCard,
      });
      const file = new File([new Uint8Array(9 * 1024 * 1024)], "large.mp4", {
        type: "video/mp4",
      });
      mockFetch.mockResolvedValue({
        headers: new Headers({ ETag: "etag-1" }),
        status: 204,
      });

      expect(yield* uploads.uploadFile(file)).toEqual({
        cardId: "card-made",
        success: true,
      });
      expect(prepareMultipartUpload).toHaveBeenCalledWith(
        expect.objectContaining({
          card: { cardType: "video", saveId: expect.any(String) },
        })
      );
      expect(cardMade).toHaveBeenCalledWith("card-made");
      expect(finalizeUploadedCard).not.toHaveBeenCalled();
    })
  );

  it.live("resumes by uploading and recording only missing parts", () =>
    Effect.gen(function* () {
      const prepareMultipartUpload = mock(() => ({
        partSize: 8 * 1024 * 1024,
        partUrls: [{ partNumber: 2, uploadUrl: "https://upload/2" }],
        sessionId: "session-resumed",
        uploadedParts: [1],
        uploadKey: "pending-resumed",
      }));
      const recordMultipartPart = mock(() => null);
      const completeMultipartUpload = mock(() => ({
        etag: '"resumed-etag"',
        size: 9 * 1024 * 1024,
        uploadKey: "pending-resumed",
      }));
      const uploads = uploadsWith({
        completeMultipartUpload,
        finalizeUploadedCard,
        prepareMultipartUpload,
        recordMultipartPart,
        uploadAndCreateCard,
      });
      const file = new File([new Uint8Array(9 * 1024 * 1024)], "resume.pdf", {
        lastModified: 456,
        type: "application/pdf",
      });
      mockFetch.mockResolvedValue({
        headers: new Headers({ ETag: "etag-2" }),
        ok: true,
        status: 204,
      });
      finalizeUploadedCard.mockResolvedValue({
        cardId: "card-resumed",
        success: true,
      });

      expect(yield* uploads.uploadFile(file)).toEqual({
        cardId: "card-resumed",
        success: true,
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(recordMultipartPart).toHaveBeenCalledWith({
        etag: "etag-2",
        partNumber: 2,
        sessionId: "session-resumed",
        size: 1024 * 1024,
      });
      expect(completeMultipartUpload).toHaveBeenCalledWith({
        sessionId: "session-resumed",
      });
    })
  );

  it.live("shows a multipart error's own message and code", () =>
    Effect.gen(function* () {
      const prepareMultipartUpload = mock(() =>
        Promise.reject(
          refused({ code: "NOT_FOUND", message: "Upload expired" })
        )
      );
      const uploads = uploadsWith({
        completeMultipartUpload: mock(),
        finalizeUploadedCard,
        prepareMultipartUpload,
        recordMultipartPart: mock(),
        uploadAndCreateCard,
      });
      const file = new File([new Uint8Array(9 * 1024 * 1024)], "large.png", {
        type: "image/png",
      });

      const result = yield* uploads.uploadFile(file);

      expect(result).toEqual({
        success: false,
        error: "Upload expired",
        errorCode: "NOT_FOUND",
      } as any);
      expect(mockFetch).not.toHaveBeenCalled();
    })
  );
});
