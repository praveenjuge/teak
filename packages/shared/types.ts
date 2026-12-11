import type { CardErrorCode } from "./constants";

/**
 * A card with its transcript read in from `cardTextContents`: card details,
 * search and API responses carry it as `aiTranscript`, the card row never.
 */
export type WithTranscript<Card> = Card & { aiTranscript?: string };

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
