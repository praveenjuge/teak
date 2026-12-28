import {
  MAX_FOLDERS_PER_CARD,
  MAX_FOLDERS_PER_USER,
} from "@teak/shared/cards/folders";
import {
  Folder,
  FolderCardsResult,
  FolderList,
  FolderRuleRun,
} from "../schemas/library";
import type { ApiOperations } from "./build";

const notFound = "Folder not found";

export const folderOperations = {
  listFolders: {
    summary: "List folders",
    description: "Every folder in the account, sorted by name.",
    response: FolderList,
    responseDescription: "Folders",
  },
  createFolder: {
    summary: "Create a folder",
    description: `An account can have up to ${MAX_FOLDERS_PER_USER} folders.`,
    status: 201,
    response: Folder,
    responseDescription: "Folder created",
    errors: {
      400: "Invalid name or color",
      409: "A folder with this name exists (`CONFLICT`), the account has the most folders it can (`LIMIT_REACHED`), or the most folders with rules (`RULE_LIMIT`)",
    },
  },
  getFolder: {
    summary: "Get a folder",
    response: Folder,
    responseDescription: "Folder",
    errors: { 404: notFound },
  },
  updateFolder: {
    summary: "Rename, recolor or change the rules of a folder",
    description:
      "Saving new auto-tags, or a new or resumed auto-file search, starts a rule run over the cards already in the library; the response's `ruleRunId` names it.",
    response: Folder,
    responseDescription: "Folder updated",
    errors: {
      404: notFound,
      409: "A folder with this name exists (`CONFLICT`) or the account has rules on the most folders it can (`RULE_LIMIT`)",
    },
  },
  deleteFolder: {
    summary: "Delete a folder",
    description:
      "Deletes the folder at once; its cards are kept and leave the folder shortly after.",
    responseDescription: "Folder deleted",
    errors: { 404: notFound },
  },
  addCardsToFolder: {
    summary: "Add cards to a folder",
    description: `Adding a card already in the folder succeeds without change. A card can be in up to ${MAX_FOLDERS_PER_CARD} folders.`,
    response: FolderCardsResult,
    responseDescription: "Per-card results",
    errors: {
      404: notFound,
      409: "SMART_FOLDER: a smart folder shows the cards its search matches; cards cannot be added to it",
    },
  },
  removeCardsFromFolder: {
    summary: "Remove cards from a folder",
    response: FolderCardsResult,
    responseDescription: "Per-card results",
    errors: {
      404: notFound,
      409: "SMART_FOLDER: the folder is a smart folder",
    },
  },
  getFolderRuleRun: {
    summary: "Get a folder rule run",
    description:
      "How far a pass of the folder's rules over the library has got, and whether it can still be undone.",
    response: FolderRuleRun,
    responseDescription: "Rule run",
    errors: { 404: "Folder or rule run not found" },
  },
  undoFolderRuleRun: {
    summary: "Undo a folder rule run",
    description:
      "Takes the folder off the cards the run filed and the tags off the cards it tagged, where they are still there. The rules stay, and never put those cards or tags back.",
    response: FolderRuleRun,
    responseDescription: "The run, now undoing",
    errors: {
      404: "Folder or rule run not found",
      409: "The run is more than a day old",
    },
  },
} satisfies ApiOperations;
