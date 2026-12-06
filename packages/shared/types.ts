import type { Doc } from "./model";

export type { Doc, Id } from "./model";

/** A card's stored fields, without its ID and creation time. */
export type CardData = Omit<Doc<"cards">, "_id" | "_creationTime">;

/**
 * A card with its transcript read in from `cardTextContents`: card details,
 * search and API responses carry it as `aiTranscript`, the card row never.
 */
export type WithTranscript<Card> = Card & { aiTranscript?: string };

export type CardMetadata = Doc<"cards">["metadata"];

export type FileMetadata = Doc<"cards">["fileMetadata"];

export interface UploadFileSuccessResult {
  cardId: string;
  success: true;
}

export interface UploadFileErrorResult {
  error: string;
  errorCode?: CardErrorCode | (string & {});
  success: false;
}

export type UploadFileResult = UploadFileSuccessResult | UploadFileErrorResult;

export type UploadMultipleFilesResultItem = UploadFileResult & { file: string };

import type { CardErrorCode } from "./constants";
