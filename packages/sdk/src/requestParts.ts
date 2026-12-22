import {
  CARD_LIST_PARAM_NAMES,
  CARD_LIST_PARAMS,
  type CardListParam,
  type CardListParamSpec,
} from "@teak/api/contract";
import { type CardListInput, normalizeLimit } from "./model";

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

/** The card list filters as a query string. */
export const buildCardsSearchParams = (input: CardListInput) => {
  const search = new URLSearchParams();
  for (const param of CARD_LIST_PARAM_NAMES) {
    for (const value of paramValues(input, param)) {
      search.append(param, value);
    }
  }
  return search.toString();
};
