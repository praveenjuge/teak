import {
  getRawAttribute,
  type RawSelectorMap,
} from "@teak/shared/linkCategory/providers/common";
import { Effect, Result, Schema } from "effect";
import {
  buildFacts,
  factValue,
  formatAuthors,
  jsonLdNodes,
  looseField,
  orRemoteFallback,
  type RemoteDetails,
  type RemoteFetchDeps,
  remoteJsonAs,
} from "./common";

const ISBN_SEPARATORS_REGEX = /[\s-]/g;
const ISBN_10_REGEX = /^\d{9}[\dX]$/;
const ISBN_13_REGEX = /^97[89]\d{10}$/;
const AMAZON_ISBN_PATH_REGEX = /\/(?:dp|gp\/product)\/(\d{9}[\dXx])(?:[/?]|$)/;
const AUTHOR_KEY_REGEX = /^\/authors\/OL\d+A$/;
const MAX_AUTHOR_LOOKUPS = 2;

/** The fields Teak reads from an Open Library edition. */
const OpenLibraryEdition = Schema.Struct({
  authors: looseField(
    Schema.Array(Schema.Struct({ key: looseField(Schema.String) }))
  ),
  covers: looseField(Schema.Array(Schema.Number)),
  isbn_10: looseField(Schema.Array(Schema.String)),
  isbn_13: looseField(Schema.Array(Schema.String)),
  number_of_pages: looseField(Schema.Number),
  publish_date: looseField(Schema.String),
  publishers: looseField(Schema.Array(Schema.String)),
});
type OpenLibraryEdition = typeof OpenLibraryEdition.Type;

const OpenLibraryAuthor = Schema.Struct({ name: looseField(Schema.String) });

const isValidIsbn10 = (isbn: string): boolean => {
  if (!ISBN_10_REGEX.test(isbn)) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const char = isbn[index];
    const digit = char === "X" ? 10 : Number(char);
    sum += (10 - index) * digit;
  }
  return sum % 11 === 0;
};

const isValidIsbn13 = (isbn: string): boolean => {
  if (!ISBN_13_REGEX.test(isbn)) {
    return false;
  }
  let sum = 0;
  for (let index = 0; index < 13; index += 1) {
    sum += Number(isbn[index]) * (index % 2 === 0 ? 1 : 3);
  }
  return sum % 10 === 0;
};

export const normalizeIsbn = (value: unknown): string | undefined => {
  if (typeof value !== "string" && typeof value !== "number") {
    return;
  }
  const isbn = String(value).replace(ISBN_SEPARATORS_REGEX, "").toUpperCase();
  return isValidIsbn10(isbn) || isValidIsbn13(isbn) ? isbn : undefined;
};

const bookIsbns = (entities: unknown[]): unknown[] =>
  jsonLdNodes(entities).flatMap((entity) => {
    const record = entity as Record<string, unknown> | null;
    const types = [record?.["@type"]].flat();
    return types.includes("Book") ? [record?.isbn].flat() : [];
  });

/**
 * The first valid ISBN on the page: its `books:isbn` tag, JSON-LD
 * `Book.isbn`, or an Amazon `/dp/<ISBN-10>` path.
 */
const amazonPathIsbn = (sourceUrl: string): string | undefined =>
  Result.try(
    () => new URL(sourceUrl).pathname.match(AMAZON_ISBN_PATH_REGEX)?.[1]
  ).pipe(Result.getOrElse(() => undefined));

export const findIsbn = ({
  entities,
  provider,
  rawMap,
  sourceUrl,
}: {
  entities: unknown[];
  provider?: string;
  rawMap: RawSelectorMap;
  sourceUrl: string;
}): string | undefined => {
  const candidates: unknown[] = [
    getRawAttribute(rawMap, "meta[property='books:isbn']", "content"),
    ...bookIsbns(entities),
  ];
  if (provider === "amazon") {
    candidates.push(amazonPathIsbn(sourceUrl));
  }
  for (const candidate of candidates) {
    const isbn = normalizeIsbn(candidate);
    if (isbn) {
      return isbn;
    }
  }
};

const authorNames = (
  edition: OpenLibraryEdition,
  deps: RemoteFetchDeps
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const keys = (edition.authors ?? [])
      .map((author) => author?.key)
      .filter((key): key is string => !!key && AUTHOR_KEY_REGEX.test(key));
    // A missing author leaves a gap ("et al."), not a failed lookup.
    const authors = yield* Effect.all(
      keys
        .slice(0, MAX_AUTHOR_LOOKUPS)
        .map((key) =>
          remoteJsonAs(
            OpenLibraryAuthor,
            `https://openlibrary.org${key}.json`,
            deps
          ).pipe(orRemoteFallback({ data: null }))
        ),
      { concurrency: "unbounded" }
    );
    const names = authors
      .map(({ data }) => data?.name)
      .filter((name): name is string => typeof name === "string");
    const listed = formatAuthors(names);
    return listed && keys.length > names.length ? `${listed} et al.` : listed;
  });

export const openLibraryDetails = (
  isbn: string,
  deps: RemoteFetchDeps
): Effect.Effect<RemoteDetails | null> =>
  Effect.gen(function* () {
    const { data: edition } = yield* remoteJsonAs(
      OpenLibraryEdition,
      `https://openlibrary.org/isbn/${isbn}.json`,
      deps
    );
    return yield* editionDetails(isbn, edition, deps);
  }).pipe(orRemoteFallback(null));

export const fetchOpenLibraryDetails = (
  isbn: string,
  deps: RemoteFetchDeps
): Promise<RemoteDetails | null> =>
  Effect.runPromise(openLibraryDetails(isbn, deps));

const editionDetails = (
  isbn: string,
  edition: OpenLibraryEdition,
  deps: RemoteFetchDeps
): Effect.Effect<RemoteDetails> =>
  Effect.gen(function* () {
    const authors = yield* authorNames(edition, deps);
    const pages = edition.number_of_pages;
    const details: RemoteDetails = {
      source: "open_library",
      facts: buildFacts([
        ["Authors", factValue(authors)],
        [
          "Pages",
          Number.isSafeInteger(pages) && (pages as number) > 0
            ? String(pages)
            : undefined,
        ],
        ["Publisher", factValue(edition.publishers?.[0])],
        ["Published", factValue(edition.publish_date)],
        ["ISBN", normalizeIsbn(edition.isbn_13?.[0]) ?? isbn],
      ]),
    };
    if (
      edition.covers?.some((cover) => Number.isSafeInteger(cover) && cover > 0)
    ) {
      details.imageUrl = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`;
    }
    return details;
  });
