// Shadow reads compare Convex's answer to a read with teak-api's answer to
// the same read. Two answers match when they hold the same values, after
// what may differ between two correct backends is set aside:
//
// - Pagination cursors. Each backend writes its own, so a cursor is never
//   compared, only whether there is one.
// - Signed file links. A link's signature and expiry depend on when and
//   with which key it was signed; its origin and path are compared.
// - Countdowns from each backend's own clock, within a minute.
// - Paging hints (`splitCursor`, `pageStatus`): Convex suggests splitting a
//   page by how much it read; a client that gets none keeps its page whole.
// - An error message past its first line, which quotes the arguments as
//   each backend prints them.
// - The order of ranked results. FTS5 ranks differently from Convex search
//   (the plan's "Search ranking" risk), so a ranked list compares as a set
//   of documents by ID, and each document by its fields.

/** A JSON value as either backend answers it. */
export type Json =
  | boolean
  | null
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export interface Answer {
  body: Json;
  status: number;
}

export interface Difference {
  convex?: string;
  path: string;
  teakApi?: string;
}

export interface Comparison {
  differences: Difference[];
  match: boolean;
  /** More differences than `differences` holds. */
  truncated: boolean;
}

/** Keys that hold a backend's own pagination cursor. */
const CURSOR_KEYS = new Set([
  "continueCursor",
  "cursor",
  "nextCursor",
  "splitCursor",
]);

/** Signed-link query parameters (`@teak/files-protocol`). */
const SIGNATURE_PARAMS = ["exp", "sig", "signature", "expires"];

/**
 * Countdowns each backend computes from its own clock (until a quota
 * resets, until the next export may start): they compare as equal within a
 * minute, since the two answers are computed moments apart.
 */
const CLOCK_KEYS = new Set(["nextAvailableAt", "quotaResetMs"]);
const CLOCK_TOLERANCE_MS = 60_000;

/** Keys that hold a backend's paging hints, never compared. */
const HINT_KEYS = new Set(["pageStatus", "splitCursor"]);

const MAX_DIFFERENCES = 25;
const MAX_VALUE_CHARS = 160;

const SIGNED_URL = /^https?:\/\/[^\s?#]+\?[^\s#]*\b(?:sig|signature)=/u;

/** A link's signature value, wherever it sits in a shown value. */
const SIGNATURE_VALUE = /([?&](?:sig|signature)=)[^&"\s#]*/gu;

/** A link without its signature, so two signings of one file are equal. */
const unsigned = (value: string): string => {
  if (!SIGNED_URL.test(value)) {
    return value;
  }
  try {
    const url = new URL(value);
    for (const param of SIGNATURE_PARAMS) {
      url.searchParams.delete(param);
    }
    return url.toString();
  } catch {
    return value;
  }
};

const isObject = (value: Json): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A document's ID: Convex's `_id`, or the public API's `id`. */
const documentId = (value: Json): string | null => {
  if (!isObject(value)) {
    return null;
  }
  const id = value._id ?? value.id;
  return typeof id === "string" ? id : null;
};

/**
 * A value as a difference records it, without any link's signature: a
 * signature opens the file, and differences are kept in D1 and shown in the
 * summary. Whether a link is signed still shows.
 */
const shown = (value: Json | undefined): string | undefined => {
  if (value === undefined) {
    return;
  }
  const text = JSON.stringify(value).replace(SIGNATURE_VALUE, "$1…");
  return text.length > MAX_VALUE_CHARS
    ? `${text.slice(0, MAX_VALUE_CHARS)}…`
    : text;
};

class Differ {
  readonly differences: Difference[] = [];
  private readonly ranked: boolean;
  truncated = false;

  constructor(ranked: boolean) {
    this.ranked = ranked;
  }

  add(path: string, convex: Json | undefined, teakApi: Json | undefined) {
    if (this.differences.length >= MAX_DIFFERENCES) {
      this.truncated = true;
      return;
    }
    this.differences.push({
      path: path || "$",
      convex: shown(convex),
      teakApi: shown(teakApi),
    });
  }

  compare(path: string, convex: Json | undefined, teakApi: Json | undefined) {
    if (typeof convex === "string" && typeof teakApi === "string") {
      // A link signed on one side only differs, whatever its path.
      if (
        SIGNED_URL.test(convex) !== SIGNED_URL.test(teakApi) ||
        unsigned(convex) !== unsigned(teakApi)
      ) {
        this.add(path, convex, teakApi);
      }
      return;
    }
    if (Array.isArray(convex) && Array.isArray(teakApi)) {
      this.compareArrays(path, convex, teakApi);
      return;
    }
    if (convex !== undefined && teakApi !== undefined) {
      if (isObject(convex) && isObject(teakApi)) {
        this.compareObjects(path, convex, teakApi);
        return;
      }
      if (Object.is(convex, teakApi)) {
        return;
      }
    }
    this.add(path, convex, teakApi);
  }

  private compareObjects(
    path: string,
    convex: { [key: string]: Json },
    teakApi: { [key: string]: Json }
  ) {
    const keys = new Set([...Object.keys(convex), ...Object.keys(teakApi)]);
    for (const key of [...keys].sort()) {
      const at = `${path}.${key}`;
      if (HINT_KEYS.has(key)) {
        continue;
      }
      const convexValue = convex[key];
      const teakApiValue = teakApi[key];
      if (
        CLOCK_KEYS.has(key) &&
        typeof convexValue === "number" &&
        typeof teakApiValue === "number"
      ) {
        if (Math.abs(convexValue - teakApiValue) > CLOCK_TOLERANCE_MS) {
          this.add(at, convexValue, teakApiValue);
        }
        continue;
      }
      if (
        key === "error" &&
        typeof convex[key] === "string" &&
        typeof teakApi[key] === "string"
      ) {
        const firstLine = (text: string) => text.split("\n")[0];
        if (
          firstLine(convex[key] as string) !== firstLine(teakApi[key] as string)
        ) {
          this.add(at, convex[key], teakApi[key]);
        }
        continue;
      }
      if (CURSOR_KEYS.has(key)) {
        // Only whether there is a next page, not where it starts.
        const hasNext = (value: Json | undefined) =>
          value !== undefined && value !== null && value !== "";
        if (hasNext(convex[key]) !== hasNext(teakApi[key])) {
          this.add(at, convex[key], teakApi[key]);
        }
        continue;
      }
      this.compare(at, convex[key], teakApi[key]);
    }
  }

  private compareArrays(path: string, convex: Json[], teakApi: Json[]) {
    const byId = (items: Json[]) => {
      const map = new Map<string, Json>();
      for (const item of items) {
        const id = documentId(item);
        if (id === null || map.has(id)) {
          return null;
        }
        map.set(id, item);
      }
      return map;
    };
    const convexById = this.ranked ? byId(convex) : null;
    const teakApiById = this.ranked ? byId(teakApi) : null;
    if (convexById && teakApiById) {
      for (const [id, item] of convexById) {
        this.compare(`${path}[${id}]`, item, teakApiById.get(id));
      }
      for (const [id, item] of teakApiById) {
        if (!convexById.has(id)) {
          this.add(`${path}[${id}]`, undefined, item);
        }
      }
      return;
    }
    if (convex.length !== teakApi.length) {
      this.add(`${path}.length`, convex.length, teakApi.length);
    }
    const shared = Math.min(convex.length, teakApi.length);
    for (let index = 0; index < shared; index += 1) {
      this.compare(`${path}[${index}]`, convex[index], teakApi[index]);
    }
  }
}

/**
 * Compares two answers to one read. `ranked` reads (search) compare their
 * lists as sets of documents by ID.
 */
export const compareAnswers = (
  convex: Answer,
  teakApi: Answer,
  { ranked = false }: { ranked?: boolean } = {}
): Comparison => {
  const differ = new Differ(ranked);
  if (convex.status !== teakApi.status) {
    differ.add("status", convex.status, teakApi.status);
  }
  differ.compare("", convex.body, teakApi.body);
  return {
    differences: differ.differences,
    match: differ.differences.length === 0,
    truncated: differ.truncated,
  };
};
