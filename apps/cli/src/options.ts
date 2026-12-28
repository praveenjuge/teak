import {
  CARD_LIST_PARAMS,
  type CardListParam,
  MAX_SHUFFLE_SEED,
  SEARCH_QUERY_HELP,
} from "@teak/api/contract";
import { htmlLang } from "@teak/shared/i18n/locales";
import { formatSearchQualifier } from "@teak/shared/search/qualifiers";
import { parseShuffleSeed } from "@teak/shared/search/shuffle";
import { parsePaletteHex } from "@teak/shared/utils/colorUtils";
import { Effect, Result } from "effect";
import type { CardListInput, CardSort, CardType, SearchMode } from "teak-sdk";
import { parsed, repeated, text, toggle } from "./commandKit";
import { InvalidArgumentError } from "./errors";
import { cliLocale, text as message } from "./i18n";
import { printWarning } from "./runtime";

const CARD_TYPES = CARD_LIST_PARAMS.type.values;
const CARD_SORTS = CARD_LIST_PARAMS.sort.values;
const SEARCH_MODES = CARD_LIST_PARAMS.mode.values;

const WHOLE_NUMBER_REGEX = /^\d+$/;

const wholeNumber = (value: string) =>
  WHOLE_NUMBER_REGEX.test(value.trim()) ? Number(value) : Number.NaN;

/** A flag's value as the command reads it, or why it can't. */
export type Parsed<A> = Result.Result<A, InvalidArgumentError>;

const refuse = (reason: string) =>
  Result.fail(new InvalidArgumentError(reason));

export const parseLimit = (value: string): Parsed<number> => {
  const limit = wholeNumber(value);
  return Number.isSafeInteger(limit) && limit >= 1
    ? Result.succeed(limit)
    : refuse(message("options.limit.invalid"));
};

const RELATIVE_TIME_REGEX = /^(\d+)\s*(s|m|h|d|w)$/i;
const ISO_DATE_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/i;
const UNIT_MS: Record<string, number> = {
  d: 86_400_000,
  h: 3_600_000,
  m: 60_000,
  s: 1000,
  w: 604_800_000,
};

/**
 * A point in time: an ISO date or date-time (a date alone is midnight UTC), a
 * relative age such as 30m, 2h, 3d or 1w (that long ago), or a millisecond
 * timestamp.
 */
export const parseTime = (value: string, now = Date.now()): Parsed<number> => {
  const written = value.trim();
  const whole = wholeNumber(written);
  if (Number.isSafeInteger(whole)) {
    return Result.succeed(whole);
  }
  const relative = RELATIVE_TIME_REGEX.exec(written);
  if (relative) {
    return Result.succeed(
      now -
        Number(relative[1]) * (UNIT_MS[(relative[2] ?? "").toLowerCase()] ?? 0)
    );
  }
  const date = ISO_DATE_REGEX.test(written) ? Date.parse(written) : Number.NaN;
  return Number.isFinite(date) && date >= 0
    ? Result.succeed(date)
    : refuse(message("options.time.invalid"));
};

const parseTimestamp = (value: string) => parseTime(value);

const DURATION_REGEX = /^(\d+)\s*(s|m|h)?$/i;

export const parseDuration = (value: string): Parsed<number> => {
  const match = DURATION_REGEX.exec(value.trim());
  const ms = match
    ? Number(match[1]) * (UNIT_MS[(match[2] ?? "s").toLowerCase()] ?? 0)
    : 0;
  return Number.isSafeInteger(ms) && ms > 0
    ? Result.succeed(ms)
    : refuse(message("options.timeout.invalid"));
};

export const DEFAULT_WAIT_TIMEOUT_MS = 10 * 60_000;

export const formatDuration = (ms: number) => {
  if (ms % 3_600_000 === 0) {
    return `${ms / 3_600_000}h`;
  }
  if (ms % 60_000 === 0) {
    return `${ms / 60_000}m`;
  }
  return `${Math.ceil(ms / 1000)}s`;
};

export const parseType = (value: string): Parsed<CardType> =>
  (CARD_TYPES as readonly string[]).includes(value)
    ? Result.succeed(value as CardType)
    : refuse(
        message("options.oneOf", {
          name: "type",
          values: CARD_TYPES.join(", "),
        })
      );

export const oneOf =
  <const Value extends string>(name: string, values: readonly Value[]) =>
  (value: string): Parsed<Value> => {
    const normalized = value.trim().toLowerCase();
    const known = values.find((candidate) => candidate === normalized);
    return known === undefined
      ? refuse(message("options.oneOf", { name, values: values.join(", ") }))
      : Result.succeed(known);
  };

const parseHex = (value: string): Parsed<string> =>
  /^#?(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value.trim())
    ? Result.succeed(value.trim())
    : refuse(message("options.hex.invalid"));

export const parsePaletteColor = (value: string): Parsed<string> => {
  const hex = parsePaletteHex(value);
  return hex
    ? Result.succeed(hex)
    : refuse(message("options.paletteColor.invalid"));
};

/** A task of a note, by its text as typed. */
export const parseTaskText = (value: string): Parsed<string> =>
  Result.succeed(value);

const listed = (values: readonly string[]) =>
  new Intl.ListFormat(htmlLang(cliLocale()), { type: "disjunction" }).format(
    values
  );

const isCardSort = (value: unknown): value is CardSort =>
  (CARD_SORTS as readonly unknown[]).includes(value);

export const parseSort = (value: string): Parsed<CardSort> =>
  isCardSort(value)
    ? Result.succeed(value)
    : refuse(
        message("options.mustBe", { name: "sort", values: listed(CARD_SORTS) })
      );

export const parseMode = (value: string): Parsed<SearchMode> =>
  (SEARCH_MODES as readonly string[]).includes(value)
    ? Result.succeed(value as SearchMode)
    : refuse(
        message("options.mustBe", {
          name: "mode",
          values: listed(SEARCH_MODES),
        })
      );

export const parseSeed = (value: string): Parsed<number> => {
  const seed = parseShuffleSeed(value.trim());
  return seed === undefined
    ? refuse(message("options.seed.invalid", { max: MAX_SHUFFLE_SEED }))
    : Result.succeed(seed);
};

/** `--all` stops here and says how to continue, so a listing can't run forever. */
export const MAX_ALL_CARDS = 10_000;

export const hiddenCursorFlag = () =>
  text("cursor", message("options.cursor.help"), {
    hidden: true,
    metavar: "CURSOR",
  });

/** Where a listing continues from: `--next`, or its old name `--cursor`. */
export const cursorOption = (input: object) => {
  const { cursor, next } = input as Record<string, unknown>;
  if (typeof next === "string") {
    return next;
  }
  return typeof cursor === "string" ? cursor : undefined;
};

/** Says that `--cursor` is now `--next`, when a listing used it. */
export const warnRenamedCursor = (input: object) => {
  const { cursor, json, next } = input as Record<string, unknown>;
  return typeof next !== "string" && typeof cursor === "string"
    ? printWarning(message("options.cursor.renamed"), { json: json === true })
    : Effect.void;
};

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.length > 0 ? value : undefined;

const tagFilter = (options: Record<string, unknown>) => {
  const tags = strings(options.tag) ?? [];
  const query = typeof options.query === "string" ? options.query : undefined;
  if (tags.length < 2) {
    return { query, tag: tags[0] };
  }
  const anyTag = `(${tags
    .map((value) => formatSearchQualifier({ key: "tag", value }))
    .join(" OR ")})`;
  // Grouped, so the tags hold for every branch of a search with OR in it:
  // a space binds tighter than OR, and `a OR b (tags)` would tag only b.
  return { query: query ? `(${query}) ${anyTag}` : anyTag, tag: undefined };
};

const timeZoneOption = ({ timeZone }: Record<string, unknown>) =>
  typeof timeZone === "string"
    ? timeZone
    : Intl.DateTimeFormat().resolvedOptions().timeZone;

export const queryOptions = (
  options: Record<string, unknown>
): CardListInput & { include: string } => {
  const sort = isCardSort(options.sort) ? options.sort : undefined;
  const date = typeof options.date === "string" ? options.date : undefined;
  const { query, tag } = tagFilter(options);
  return {
    createdAfter:
      typeof options.createdAfter === "number"
        ? options.createdAfter
        : undefined,
    createdBefore:
      typeof options.createdBefore === "number"
        ? options.createdBefore
        : undefined,
    cursor: cursorOption(options),
    date,
    favorited: options.favorited === true,
    hex: strings(options.hex),
    hue: strings(options.hue),
    include: typeof options.include === "string" ? options.include : "content",
    limit: typeof options.limit === "number" ? options.limit : undefined,
    pinned: options.pinned === true,
    mode:
      typeof options.mode === "string"
        ? (options.mode as SearchMode)
        : undefined,
    similarTo:
      typeof options.similarTo === "string" ? options.similarTo : undefined,
    query,
    tag,
    // The API reads the date in `--date`, or in the search itself, by this.
    timeZone: date || query ? timeZoneOption(options) : undefined,
    sort,
    ...(sort === "shuffle" && typeof options.seed === "number"
      ? { shuffleSeed: options.seed }
      : {}),
    style: strings(options.style),
    trashed: options.trashed === true,
    archived: options.archived === true ? ("only" as const) : undefined,
    type: strings(options.type),
  };
};

/**
 * The flag each card list parameter has, in help order, keyed by the option
 * name the listing reads. Every parameter of the public contract needs one,
 * or this doesn't compile.
 */
const listFlags = () => ({
  query: text(
    "query",
    `${SEARCH_QUERY_HELP} ${message("options.query.quoteDash", { example: '-q "design -tag:old"' })}`,
    { alias: "q", metavar: "text" }
  ),
  similarTo: text("similar-to", message("options.similarTo.help"), {
    metavar: "id",
  }),
  type: repeated("type", message("options.type.help"), parseType, {
    metavar: "type",
  }),
  tag: repeated(
    "tag",
    message("options.tag.help"),
    (value) => Result.succeed(value.trim()),
    {
      metavar: "tag",
    }
  ),
  favorited: toggle("favorited", message("options.favorited.help")),
  pinned: toggle("pinned", message("options.pinned.help")),
  trashed: toggle("trashed", message("options.trashed.help")),
  archived: toggle("archived", message("options.archived.help")),
  folder: text("folder", message("options.folder.help"), {
    metavar: "folder",
  }),
  style: repeated(
    "style",
    message("options.style.help", {
      values: CARD_LIST_PARAMS.style.values.join(", "),
    }),
    oneOf("style", CARD_LIST_PARAMS.style.values),
    { metavar: "style" }
  ),
  hue: repeated(
    "hue",
    message("options.hue.help", {
      values: CARD_LIST_PARAMS.hue.values.join(", "),
    }),
    oneOf("hue", CARD_LIST_PARAMS.hue.values),
    { metavar: "hue" }
  ),
  hex: repeated("hex", message("options.hex.help"), parseHex, {
    metavar: "color",
  }),
  mode: parsed("mode", message("options.mode.help"), parseMode, {
    metavar: "mode",
  }),
  limit: parsed("limit", message("options.limit.help"), parseLimit, {
    alias: "n",
    metavar: "NUMBER",
  }),
  next: text("next", message("options.next.help"), {
    metavar: "CURSOR",
  }),
  sort: parsed("sort", message("options.sort.help"), parseSort, {
    metavar: "sort",
  }),
  seed: parsed("seed", message("options.seed.help"), parseSeed, {
    metavar: "NUMBER",
  }),
  createdAfter: parsed(
    "created-after",
    message("options.createdAfter.help"),
    parseTimestamp,
    { metavar: "TIME" }
  ),
  createdBefore: parsed(
    "created-before",
    message("options.createdBefore.help"),
    parseTimestamp,
    { metavar: "TIME" }
  ),
  date: text("date", message("options.date.help"), { metavar: "phrase" }),
  timeZone: text("time-zone", message("options.timeZone.help"), {
    metavar: "zone",
  }),
  include: text("include", message("options.include.help"), {
    metavar: "groups",
  }),
});

export const CARD_LIST_FLAG_NAMES: Record<CardListParam, string> = {
  q: "--query",
  similarTo: "--similar-to",
  type: "--type",
  tag: "--tag",
  favorited: "--favorited",
  pinned: "--pinned",
  trashed: "--trashed",
  archived: "--archived",
  folder: "--folder",
  style: "--style",
  hue: "--hue",
  hex: "--hex",
  mode: "--mode",
  limit: "--limit",
  cursor: "--next",
  sort: "--sort",
  shuffleSeed: "--seed",
  createdAfter: "--created-after",
  createdBefore: "--created-before",
  date: "--date",
  timeZone: "--time-zone",
  include: "--include",
};

export const listFlagFor = (param: CardListParam): string =>
  CARD_LIST_FLAG_NAMES[param];

export const listOptions = () => ({
  ...listFlags(),
  cursor: hiddenCursorFlag(),
  all: toggle("all", message("options.all.help", { count: MAX_ALL_CARDS }), {
    alias: "a",
  }),
});
