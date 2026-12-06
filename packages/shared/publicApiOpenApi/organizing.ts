import {
  CardFolders,
  RulePreview,
  SetCardFoldersRequest,
  TagSummary,
} from "../publicApiSchemas/organizing";
import { pathParameter, queryParameter, zodOperation } from "./fromZod";
import type { OpenApiOperations } from "./operations";

/** Organizing cards beyond the public folder and tag operations. */
export const organizingOperations = {
  previewFolderRule: zodOperation({
    summary: "How many cards a smart folder's search would hold",
    security: "session",
    parameters: [queryParameter("q", "The search, as a smart folder saves it")],
    response: RulePreview,
  }),
  restoreFolder: zodOperation({
    summary: "Bring back a deleted folder",
    security: "session",
    parameters: [pathParameter("folderId")],
    response: { $ref: "#/components/schemas/Folder" },
    errors: { 404: "NOT_FOUND: no such folder" },
  }),
  setCardFolders: zodOperation({
    summary: "Set the folders a card is in",
    security: "session",
    parameters: [pathParameter("cardId")],
    body: SetCardFoldersRequest,
    response: CardFolders,
    errors: { 404: "NOT_FOUND: no such card or folder" },
  }),
  getTagSummary: zodOperation({
    summary: "Every tag with its card count",
    security: "session",
    response: TagSummary,
  }),
  requestTagSummary: zodOperation({
    summary: "Ask Teak to count the tags again",
    security: "session",
  }),
  getLatestTagOperation: zodOperation({
    summary: "The latest tag change and how it's going",
    security: "session",
    response: { $ref: "#/components/schemas/LatestTagOperation" },
  }),
} satisfies OpenApiOperations;
