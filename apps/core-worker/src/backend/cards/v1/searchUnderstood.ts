import type { SearchUnderstood } from "@teak/api/schemas/cards";
import {
  formatSearchQualifier,
  type ParsedSearchQuery,
  parseSearchQuery,
  type SearchQualifier,
  searchExpressionParts,
} from "@teak/shared/search/qualifiers";
import {
  parseTimeSearchQuery,
  splitTimePhrase,
  type TimeFilter,
} from "@teak/shared/utils/timeSearch";
import { DateTime, Effect, Option } from "effect";
import type { V1Error } from "../../reads/v1/envelope";
import {
  invalidInput,
  parseOptionalString,
  parseTimestampQuery,
} from "./cardParams";

// What a card search understood: `date` and `timeZone` read as a range of
// saved dates, and the parts of `q` as the filters they are, so a client can
// show both without a parser of its own.

const DATE_HELP =
  "Query parameter `date` must be words for a time, such as `today`, `last week`, `june 2024`, `2024-06-05` or `june 2024 to august 2024`";

const TIME_ZONE_HELP =
  "Query parameter `timeZone` must be an IANA time zone, such as `Europe/Paris`";

export interface UnderstoodDate extends TimeFilter {
  /** The words it was read from. */
  readonly words: string;
}

/**
 * Reads date words by the calendar of `timeZone`. The shared parser counts
 * days on `Date`'s local fields, so it gets the zone's own date as if it were
 * local, and each day it answers with goes back to its midnight in the zone.
 */
const inTimeZone = <Read extends { range: TimeFilter["range"] }>(
  now: number,
  timeZone: DateTime.TimeZone,
  read: (localNow: Date) => Read | null
): Option.Option<Read> => {
  const { day, month, year } = DateTime.toParts(
    DateTime.makeZonedUnsafe(now, { timeZone })
  );
  const midnight = (localTime: number) => {
    const local = new Date(localTime);
    return DateTime.toEpochMillis(
      DateTime.makeZonedUnsafe(
        {
          day: local.getDate(),
          month: local.getMonth() + 1,
          year: local.getFullYear(),
        },
        { adjustForTimeZone: true, timeZone }
      )
    );
  };
  return Option.map(
    Option.fromNullishOr(read(new Date(year, month - 1, day, 12))),
    (found) => ({
      ...found,
      range: {
        end: midnight(found.range.end),
        start: midnight(found.range.start),
      },
    })
  );
};

/** Puts the date words back beside the rest of `q`. */
type Restore = (rest: string) => string;

const unchanged: Restore = (rest) => rest;

/** The date words in `q`: all of it, or a phrase at its start or end. */
const dateInSearch = (
  q: string,
  now: number,
  timeZone: DateTime.TimeZone
): Option.Option<{ date: UnderstoodDate; q: string; restore: Restore }> => {
  const whole = inTimeZone(now, timeZone, (localNow) =>
    parseTimeSearchQuery(q, { now: localNow })
  );
  if (Option.isSome(whole)) {
    return Option.some({
      date: { ...whole.value, words: q },
      q: "",
      restore: unchanged,
    });
  }
  const typed = q.trim().replace(/\s+/g, " ");
  return Option.map(
    inTimeZone(now, timeZone, (localNow) => {
      const split = splitTimePhrase(q, { now: localNow });
      return split && { ...split.timeFilter, rest: split.rest };
    }),
    ({ rest, ...filter }) => {
      const dateLast = typed.startsWith(`${rest} `);
      const words = dateLast
        ? typed.slice(rest.length + 1)
        : typed.slice(0, typed.length - rest.length - 1);
      return {
        date: { ...filter, words },
        q: rest,
        restore: (respelled) =>
          dateLast ? `${respelled} ${words}` : `${words} ${respelled}`,
      };
    }
  );
};

/**
 * `query` with its date words as `createdAfter` and `createdBefore`, which
 * the rest of the read knows. `createdAfter` and `createdBefore` sent with
 * `date` replace its start or end. Words in `q` are read as a date only for
 * a caller that sends its time zone and no other date.
 */
export const readSearchDates = Effect.fnUntraced(function* (
  query: URLSearchParams,
  now: number
): Effect.fn.Return<
  {
    date: Option.Option<UnderstoodDate>;
    query: URLSearchParams;
    restore: Restore;
  },
  V1Error
> {
  const zoneName = parseOptionalString(query.get("timeZone"));
  const words = parseOptionalString(query.get("date"));
  if (!(zoneName || words)) {
    return { date: Option.none(), query, restore: unchanged };
  }
  const timeZone = yield* Effect.fromOption(
    DateTime.zoneFromString(zoneName ?? "UTC")
  ).pipe(Effect.mapError(() => invalidInput(TIME_ZONE_HELP)));
  const read = new URLSearchParams(query);
  read.delete("date");
  read.delete("timeZone");
  const dated = query.get("createdAfter") || query.get("createdBefore");
  let date = Option.none<UnderstoodDate>();
  let restore = unchanged;
  if (words) {
    const found = yield* Effect.fromOption(
      inTimeZone(now, timeZone, (localNow) =>
        parseTimeSearchQuery(words, { now: localNow })
      )
    ).pipe(Effect.mapError(() => invalidInput(DATE_HELP)));
    date = Option.some({ ...found, words });
  } else if (!dated) {
    const found = dateInSearch(query.get("q") ?? "", now, timeZone);
    if (Option.isSome(found)) {
      date = Option.some(found.value.date);
      ({ restore } = found.value);
      read.set("q", found.value.q);
    }
  }
  if (Option.isSome(date)) {
    const { end, start } = date.value.range;
    if (!read.get("createdAfter")) {
      read.set("createdAfter", String(start));
    }
    if (!read.get("createdBefore")) {
      // A range ends before its last moment; `createdBefore` includes it.
      read.set("createdBefore", String(end - 1));
    }
    date = Option.some({
      ...date.value,
      range: {
        end: (parseTimestampQuery(read.get("createdBefore")) ?? end - 1) + 1,
        start: parseTimestampQuery(read.get("createdAfter")) ?? start,
      },
    });
  }
  return { date, query: read, restore };
});

const filterOf = (qualifier: SearchQualifier) => ({
  key: qualifier.key,
  value: qualifier.value,
  query: formatSearchQualifier(qualifier),
});

/** An exclusion of one thing, or a group kept whole. */
const partFilter = (part: string) => {
  const { expression } = parseSearchQuery(part);
  if (expression?.op !== "not") {
    return { key: "any" as const, value: part, query: part };
  }
  const { item } = expression;
  if (item.op === "qualifier") {
    return {
      ...filterOf(item.qualifier),
      query: part,
      excluded: true as const,
    };
  }
  return {
    key: "words" as const,
    value:
      item.op === "term" || item.op === "phrase" ? item.value : part.slice(1),
    query: part,
    excluded: true as const,
  };
};

export const understoodSearch = (
  parsed: ParsedSearchQuery,
  date: Option.Option<UnderstoodDate>
): SearchUnderstood => ({
  words: parsed.terms,
  phrases: parsed.phrases,
  filters: [
    ...parsed.qualifiers.map(filterOf),
    ...searchExpressionParts(parsed).map(partFilter),
  ],
  ...Option.match(date, {
    onNone: () => ({}),
    onSome: ({ label, range, words }) => ({
      date: { words, label, start: range.start, end: range.end },
    }),
  }),
});
