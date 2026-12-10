/// <reference path="../../../apps/core-worker/worker-configuration.d.ts" />
/**
 * The SDK's response types against what the API's serializers return (the
 * backend's `cards/v1/cardSerialize.ts` and the `v1Reads.ts` of `folders`,
 * `tags` and `highlights`). The
 * checks are types: `bun run typecheck` fails when the API sends a field the
 * SDK doesn't declare, the SDK declares one the API never sends, or a
 * field's type disagrees. tsconfig.api-types.json checks this file with the
 * Workers runtime's types, as the Core Worker's own typecheck does.
 */

import type {
  serializeCard,
  serializeListCard,
} from "../../../apps/core-worker/src/backend/cards/v1/cardSerialize";
import type {
  serializeFolder,
  serializeFolderRuleRun,
} from "../../../apps/core-worker/src/backend/folders/v1Reads";
import type { serializeHighlight } from "../../../apps/core-worker/src/backend/highlights/v1Reads";
import type { serializeTagOperation } from "../../../apps/core-worker/src/backend/tags/v1Reads";
import type {
  Card,
  CardListItem,
  Folder,
  FolderRuleRun,
  Highlight,
  TagOperation,
} from "./index";

type IsNever<T> = [T] extends [never] ? true : false;
/** The same keys on both sides. */
type SameKeys<A, B> =
  IsNever<Exclude<keyof A, keyof B>> extends true
    ? IsNever<Exclude<keyof B, keyof A>>
    : false;
/** What the API sends fits the SDK's type. */
type Fits<Api, Sdk> = Api extends Sdk ? true : false;

type ApiCard = ReturnType<typeof serializeCard>;
type ApiListCard = ReturnType<typeof serializeListCard>;
type ApiFolder = ReturnType<typeof serializeFolder>;
type ApiRuleRun = ReturnType<typeof serializeFolderRuleRun>;
type ApiHighlight = ReturnType<typeof serializeHighlight>;
type ApiTagOperation = ReturnType<typeof serializeTagOperation>;

export const checks = {
  cardKeys: true as SameKeys<ApiCard, Card>,
  cardFits: true as Fits<ApiCard, Card>,
  listCardFits: true as Fits<ApiListCard, CardListItem>,
  // The API's folder kind and statuses are plain strings; the SDK names them.
  folderKeys: true as SameKeys<ApiFolder, Folder>,
  ruleRunKeys: true as SameKeys<ApiRuleRun, FolderRuleRun>,
  highlightKeys: true as SameKeys<ApiHighlight, Highlight>,
  highlightFits: true as Fits<ApiHighlight, Highlight>,
  tagOperationKeys: true as SameKeys<ApiTagOperation, TagOperation>,
  tagOperationFits: true as Fits<ApiTagOperation, TagOperation>,
} satisfies Record<string, true>;
