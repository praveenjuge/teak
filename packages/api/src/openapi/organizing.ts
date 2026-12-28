import { Schema } from "effect";
import { Folder, LatestTagOperation } from "../schemas/library";
import {
  CardFolders,
  RulePreview,
  SetCardFoldersRequest,
  TagSummary,
} from "../schemas/organizing";
import type { ApiOperations } from "./build";

/** Organizing cards beyond the public folder and tag operations. */
export const organizingOperations = {
  previewFolderRule: {
    summary: "How many cards a smart folder's search would hold",
    security: "session",
    query: Schema.Struct({
      q: Schema.optionalKey(
        Schema.String.annotate({
          description: "The search, as a smart folder saves it",
        })
      ),
    }),
    response: RulePreview,
  },
  restoreFolder: {
    summary: "Bring back a deleted folder",
    security: "session",
    response: Folder,
    errors: { 404: "NOT_FOUND: no such folder" },
  },
  setCardFolders: {
    summary: "Set the folders a card is in",
    security: "session",
    body: SetCardFoldersRequest,
    response: CardFolders,
    errors: { 404: "NOT_FOUND: no such card or folder" },
  },
  getTagSummary: {
    summary: "Every tag with its card count",
    security: "session",
    response: TagSummary,
  },
  requestTagSummary: {
    summary: "Does nothing: older apps call it, and tags are always counted",
    security: "session",
  },
  getLatestTagOperation: {
    summary: "The latest tag change and how it's going",
    security: "session",
    response: LatestTagOperation,
  },
} satisfies ApiOperations;
