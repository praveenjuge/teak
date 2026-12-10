import {
  TagOperation,
  TagOperationStarted,
  TagsResponse,
} from "../publicApiSchemas/library";
import type { ApiOperation, ApiOperations } from "./fromZod";

const ONE_AT_A_TIME =
  "Returns at once; poll the operation for progress. One tag change runs at a time per account.";
const RUNNING = "Another tag change is still running (`TAG_OPERATION_RUNNING`)";

const tagChange = (summary: string, description: string, conflict = RUNNING) =>
  ({
    summary,
    description: `${description} ${ONE_AT_A_TIME}`,
    status: 202,
    response: TagOperationStarted,
    responseDescription: "Tag change started",
    errors: {
      400: "Invalid tag name",
      404: "No card has the tag",
      409: conflict,
    },
  }) satisfies ApiOperation;

export const tagOperations = {
  listTags: {
    summary: "List tags",
    response: TagsResponse,
    responseDescription: "Tag summary list",
  },
  renameTag: tagChange(
    "Rename a tag",
    "Renames a tag on every card. Renaming to a different casing of the same tag recases it.",
    "Another tag change is still running (`TAG_OPERATION_RUNNING`) or a tag with the new name exists (`TAG_EXISTS`; merge into it instead)"
  ),
  mergeTags: tagChange(
    "Merge a tag into another",
    "Replaces a tag with another on every card; a card that has both keeps one."
  ),
  deleteTag: tagChange(
    "Delete a tag",
    "Removes a tag from every card. The cards are kept."
  ),
  getTagOperation: {
    summary: "Get a tag change's progress",
    response: TagOperation,
    responseDescription: "Tag operation",
    errors: { 404: "Tag operation not found" },
  },
} satisfies ApiOperations;
