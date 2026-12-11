// How the SDK reads the API's answers and writes its queries; internal.
import {
  CARD_LIST_PARAM_NAMES,
  CARD_LIST_PARAMS,
  type CardListParam,
  type CardListParamSpec,
} from "@teak/shared/publicApiContract";
import { isObject, TeakApiError } from "./errors";
import {
  type Card,
  type CardContent,
  type CardListInput,
  type CardsPage,
  type CreateCardResponse,
  type CreateUploadResponse,
  type Folder,
  type FolderCardsResult,
  type FolderRuleRun,
  type Highlight,
  type LatestExport,
  type Me,
  normalizeLimit,
  type RefreshCardResponse,
  type SavedPdf,
  type TagOperation,
  type TagSummary,
} from "./model";

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");
export const byteLengthForBody = (bytes: BodyInit): number | null => {
  if (bytes instanceof ArrayBuffer) {
    return bytes.byteLength;
  }
  if (ArrayBuffer.isView(bytes)) {
    return bytes.byteLength;
  }
  if (typeof Blob !== "undefined" && bytes instanceof Blob) {
    return bytes.size;
  }
  if (typeof bytes === "string") {
    return new TextEncoder().encode(bytes).byteLength;
  }
  return null;
};

export const asList = (
  value?: string | readonly string[]
): readonly string[] => {
  if (Array.isArray(value)) {
    return value;
  }
  return typeof value === "string" ? [value] : [];
};
/** One parameter's values as the query string writes them. */
export const paramValues = (
  input: CardListInput,
  param: CardListParam
): readonly string[] => {
  const spec: CardListParamSpec = CARD_LIST_PARAMS[param];
  if (param === "limit") {
    return [String(normalizeLimit(input.limit))];
  }
  // A seed means nothing without the order it seeds.
  if (param === "shuffleSeed" && input.sort !== "shuffle") {
    return [];
  }
  const value: unknown = param === "q" ? input.query : input[param];
  switch (spec.kind) {
    case "boolean":
      return value === true ? ["true"] : [];
    case "integer":
    case "timestamp":
      return typeof value === "number" ? [String(value)] : [];
    default:
      // Text and enums: trimmed, blank ones and the API's default left out.
      return asList(value as string | readonly string[] | undefined)
        .filter((entry) => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "" && entry !== spec.default)
        .slice(0, spec.repeatable ? undefined : 1);
  }
};

/**
 * The card list filters as the API's query takes them: a flag, a number,
 * one text value, or a list for a parameter that repeats.
 */
export const cardListQuery = (
  input: CardListInput
): Record<string, unknown> => {
  const query: Record<string, unknown> = {};
  for (const param of CARD_LIST_PARAM_NAMES) {
    const values = paramValues(input, param);
    if (values.length === 0) {
      continue;
    }
    const spec: CardListParamSpec = CARD_LIST_PARAMS[param];
    switch (spec.kind) {
      case "boolean":
        query[param] = true;
        break;
      case "integer":
      case "timestamp":
        query[param] = Number(values[0]);
        break;
      default:
        query[param] = spec.repeatable ? values : values[0];
    }
  }
  return query;
};
export const asCard = (value: unknown): Card => {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.content !== "string"
  ) {
    throw new TeakApiError(
      "PARSE_ERROR",
      "Teak returned an unexpected card payload."
    );
  }
  return value as unknown as Card;
};
export const asPage = (value: unknown): CardsPage => {
  if (
    !(isObject(value) && Array.isArray(value.items) && isObject(value.pageInfo))
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as CardsPage;
};
export const asPinnedCards = (value: unknown): CardsPage["items"] => {
  if (!(isObject(value) && Array.isArray(value.items))) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value.items as CardsPage["items"];
};
export const asFolder = (value: unknown): Folder => {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string"
  ) {
    throw new TeakApiError(
      "PARSE_ERROR",
      "Teak returned an unexpected folder payload."
    );
  }
  return value as unknown as Folder;
};
export const asFolderRuleRun = (value: unknown): FolderRuleRun => {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.status !== "string"
  ) {
    throw new TeakApiError(
      "PARSE_ERROR",
      "Teak returned an unexpected folder rule run payload."
    );
  }
  return value as unknown as FolderRuleRun;
};
export const asFolders = (value: unknown): { items: Folder[] } => {
  if (!(isObject(value) && Array.isArray(value.items))) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return { items: value.items.map(asFolder) };
};
export const asHighlight = (value: unknown): Highlight => {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.quote !== "string"
  ) {
    throw new TeakApiError(
      "PARSE_ERROR",
      "Teak returned an unexpected highlight payload."
    );
  }
  return value as unknown as Highlight;
};
export const asHighlights = (value: unknown): { items: Highlight[] } => {
  if (!(isObject(value) && Array.isArray(value.items))) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return { items: value.items.map(asHighlight) };
};
export const asFolderCards = (value: unknown): FolderCardsResult => {
  if (
    !(
      isObject(value) &&
      isStringArray(value.updatedIds) &&
      isStringArray(value.failedIds)
    )
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return {
    updatedIds: value.updatedIds,
    failedIds: value.failedIds,
    folderLimitIds: isStringArray(value.folderLimitIds)
      ? value.folderLimitIds
      : [],
  };
};
export const asTagOperation = (value: unknown): TagOperation => {
  if (
    !isObject(value) ||
    typeof value.id !== "string" ||
    typeof value.status !== "string"
  ) {
    throw new TeakApiError(
      "PARSE_ERROR",
      "Teak returned an unexpected tag operation payload."
    );
  }
  const { operationId: _operationId, ...operation } = value;
  return operation as unknown as TagOperation;
};
export const asTags = (value: unknown): { items: TagSummary[] } => {
  if (!(isObject(value) && Array.isArray(value.items))) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return {
    items: value.items.filter(isObject).map((tag) => ({
      count: Number(tag.count) || 0,
      name: String(tag.name || ""),
    })),
  };
};
export const asCreate = (value: unknown): CreateCardResponse => {
  if (
    !isObject(value) ||
    typeof value.cardId !== "string" ||
    value.status !== "created"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as CreateCardResponse;
};
export const asRefresh = (value: unknown): RefreshCardResponse => {
  if (
    !isObject(value) ||
    typeof value.cardId !== "string" ||
    value.status !== "queued"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as RefreshCardResponse;
};
export const asSavedPdf = (value: unknown): SavedPdf => {
  if (
    !isObject(value) ||
    typeof value.cardId !== "string" ||
    typeof value.created !== "boolean"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return { cardId: value.cardId, created: value.created };
};
export const asCardContent = (value: unknown): CardContent => {
  if (
    !isObject(value) ||
    typeof value.cardId !== "string" ||
    typeof value.text !== "string" ||
    typeof value.charCount !== "number" ||
    typeof value.truncated !== "boolean" ||
    typeof value.kind !== "string"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as CardContent;
};
export const asMe = (value: unknown): Me => {
  if (
    !(isObject(value) && isObject(value.data)) ||
    typeof value.data.id !== "string"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value.data as unknown as Me;
};
export const asLatestExport = (value: unknown): LatestExport => {
  if (!isObject(value) || typeof value.canStartNew !== "boolean") {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as LatestExport;
};
export const asUpload = (value: unknown): CreateUploadResponse => {
  if (
    !isObject(value) ||
    typeof value.uploadUrl !== "string" ||
    typeof value.fileKey !== "string" ||
    value.method !== "PUT" ||
    typeof value.maxFileSize !== "number" ||
    typeof value.expiresIn !== "number"
  ) {
    throw new TeakApiError("PARSE_ERROR");
  }
  return value as unknown as CreateUploadResponse;
};

export const buildCardsSearchParams = (input: CardListInput) => {
  const search = new URLSearchParams();
  for (const param of CARD_LIST_PARAM_NAMES) {
    for (const value of paramValues(input, param)) {
      search.append(param, value);
    }
  }
  return search.toString();
};
