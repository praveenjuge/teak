import { randomUUID } from "node:crypto";
import { bulkItemProblem } from "@teak/shared/bulkItems";
import {
  BULK_CARD_OPERATIONS,
  PUBLIC_API_MAX_BULK_ITEMS,
} from "@teak/shared/publicApiContract";
import { randomShuffleSeed } from "@teak/shared/search/shuffle";
import { Effect, FileSystem } from "effect";
import {
  type BulkCardsOperation,
  type Card,
  type CardListInput,
  type CardsPage,
  parseTags,
  TeakApiError,
} from "teak-sdk";
import { TeakClient } from "teak-sdk/effect";
import { InvalidArgumentError } from "./errors";
import { addCard, readStdin } from "./files";
import {
  formatCardLines,
  formatCardTable,
  formatCreated,
  formatDetail,
  formatTagRows,
} from "./format";
import { authStatus, collectPages, resolveFolder } from "./library";
import { cursorOption, MAX_ALL_CARDS, queryOptions } from "./options";
import {
  type ClientOptions,
  EXIT,
  type GlobalOptions,
  print,
  printList,
  printTip,
  readCredentials,
  readJson,
  setExitCode,
  stderr,
} from "./runtime";

// The work behind the card, tag and auth commands that isn't in library.ts:
// each takes the command's plain options and writes its answer.

type ListMode = "list" | "search" | "favorites" | "pinned" | "similar";

export const listingJson = <T extends object>(
  page: T,
  seed: number | undefined
): T | (T & { seed: number }) =>
  seed === undefined ? page : { ...page, seed };

// Only search text someone typed can miss meaning search; repeated --tag
// filters join the search too, but have no meaning to look for.
const meaningSearchSkipped = (
  page: CardsPage,
  options: Record<string, unknown>
) =>
  page.searchMode === "keyword" &&
  options.mode !== "keyword" &&
  typeof options.query === "string" &&
  options.query.trim() !== "";

const relevanceUnscored = (page: CardsPage, options: Record<string, unknown>) =>
  options.sort === "relevance" && page.relevanceRanked === false;

const FILTER_OPTIONS = [
  "archived",
  "createdAfter",
  "createdBefore",
  "date",
  "folder",
  "hex",
  "hue",
  "query",
  "style",
  "tag",
  "type",
];

const hasFilters = (options: Record<string, unknown>) =>
  FILTER_OPTIONS.some((key) => {
    const value = options[key];
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });

const emptyListingMessage = (
  mode: ListMode,
  options: Record<string, unknown>
) => {
  // `list --favorited` and `list --similar-to` are the favorites and similar
  // listings by another name.
  let kind = mode;
  if (mode === "list" && options.similarTo) {
    kind = "similar";
  } else if (mode === "list" && options.favorited === true) {
    kind = "favorites";
  }
  // Say what the filters found, not that the whole collection is empty.
  if (kind === "search" || hasFilters(options)) {
    return kind === "search" && !hasFilters({ ...options, query: undefined })
      ? "No cards match that search."
      : "No cards match those filters.";
  }
  if (kind === "favorites") {
    return "No favorite cards yet.";
  }
  if (kind === "similar") {
    return "No similar cards yet.";
  }
  return options.trashed === true ? "Trash is empty." : "No cards.";
};

export const writeCards = Effect.fn("writeCards")(function* <
  T extends ClientOptions,
>(input: T, mode: ListMode = "list") {
  const options = input as ClientOptions & Record<string, unknown>;
  const api = yield* TeakClient;
  const shuffleSeed =
    options.sort === "shuffle" && typeof options.seed !== "number"
      ? randomShuffleSeed()
      : undefined;
  if (shuffleSeed !== undefined && !options.json) {
    yield* stderr(`seed: ${shuffleSeed}\n`);
  }
  const query = {
    ...queryOptions(
      shuffleSeed === undefined ? options : { ...options, seed: shuffleSeed }
    ),
    ...(typeof options.folder === "string"
      ? { folder: (yield* resolveFolder(api, options.folder)).id }
      : {}),
  };
  const fetchPage = (input: CardListInput) => {
    if (mode === "favorites") {
      return api.cards.favorites(input);
    }
    if (mode === "pinned") {
      return api.cards.pinned(input);
    }
    if (mode === "similar" && input.similarTo) {
      const { similarTo, ...rest } = input;
      return api.cards.similar(similarTo, rest);
    }
    return mode === "search" ? api.cards.search(input) : api.cards.list(input);
  };
  const page = yield* collectPages(
    api.cards.pages(query, fetchPage),
    options.all === true
  );
  const stoppedEarly =
    options.all === true && page.pageInfo.nextCursor !== null;
  if (options.json) {
    yield* print(
      listingJson(
        page,
        options.sort === "shuffle"
          ? (shuffleSeed ?? (options.seed as number | undefined))
          : undefined
      ),
      options
    );
  } else if (page.items.length > 0) {
    yield* print(formatCardTable(page.items), options);
  } else if (!page.similarity || page.similarity === "ok") {
    // A similar-cards listing that isn't ready says why below instead.
    yield* printList([], emptyListingMessage(mode, options), options);
  }
  if (stoppedEarly && !options.json) {
    yield* stderr(
      `Stopped at ${MAX_ALL_CARDS.toLocaleString("en-US")} cards; the listing goes on.\n`
    );
  }
  yield* writeNextPage(page.pageInfo.nextCursor, options);
  if (!options.json && page.similarity && page.similarity !== "ok") {
    yield* stderr(
      page.similarity === "pending"
        ? "Still learning about this card. Try again in a moment.\n"
        : "That card is in Trash or was not found.\n"
    );
  }
  if (!options.json && meaningSearchSkipped(page, options)) {
    yield* stderr("mode: keyword\n");
  }
  if (!options.json && relevanceUnscored(page, options)) {
    yield* stderr("relevance: unranked\n");
  }
});

/** While a listing goes on: the option that continues it, on stderr. */
export const writeNextPage = (cursor: string | null, options: GlobalOptions) =>
  !options.json && cursor !== null
    ? stderr(`Next page: --next ${cursor}\n`)
    : Effect.void;

/** One card as a change answers it: JSON, or its line. */
const printCard = (card: Card, options: GlobalOptions) =>
  print(options.json ? card : formatCardLines([card]), options);

export const favoriteCard = Effect.fn("favoriteCard")(function* (
  id: string,
  favorite: boolean,
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  yield* printCard(yield* api.cards.setFavorite(id, favorite), options);
});

export const pinCard = Effect.fn("pinCard")(function* (
  id: string,
  pinned: boolean,
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  yield* printCard(yield* api.cards.setPinned(id, pinned), options);
});

export const reorderPins = Effect.fn("reorderPins")(function* (
  ids: string[],
  options: GlobalOptions
) {
  const cards = yield* (yield* TeakClient).cards.reorderPinned(ids);
  yield* print(options.json ? cards : formatCardLines(cards), options);
});

export const markCardDone = Effect.fn("markCardDone")(function* (
  id: string,
  done: boolean,
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  yield* printCard(yield* api.cards.setDone(id, done), options);
});

export const savePdf = Effect.fn("savePdf")(function* (
  id: string,
  options: GlobalOptions
) {
  const saved = yield* (yield* TeakClient).cards.savePdf(id);
  const line = saved.created
    ? `Saved the PDF as ${saved.cardId}`
    : `Already saved as ${saved.cardId}`;
  yield* print(options.json ? saved : line, options);
});

export const createCard = Effect.fn("createCard")(function* (
  content: string | undefined,
  options: ClientOptions & {
    file?: string;
    notes?: string;
    sourceTitle?: string;
    sourceUrl?: string;
    tags?: string;
    type?: string;
    url?: string;
  }
) {
  const result = yield* addCard(content, options);
  yield* print(options.json ? result : formatCreated(result), options);
  yield* printTip(`Open it with: teak open ${result.cardId}`, options);
});

export const bulkItems = (input: unknown): unknown[] | null => {
  if (Array.isArray(input)) {
    return input;
  }
  const items = (input as { items?: unknown } | null)?.items;
  return input && typeof input === "object" && Array.isArray(items)
    ? items
    : null;
};

export const formatBulkResult = (value: unknown, position: number) => {
  const item = (value ?? {}) as {
    cardId?: unknown;
    code?: unknown;
    error?: unknown;
    index?: unknown;
    resaved?: unknown;
    status?: unknown;
  };
  const index = typeof item.index === "number" ? item.index : position;
  if (item.status === "success") {
    const resaved =
      item.resaved === true ? " (already in Teak, moved to the top)" : "";
    return `[${index}] ${String(item.cardId ?? "ok")}${resaved}`;
  }
  const message = typeof item.error === "string" ? item.error : "failed";
  return `[${index}] ${typeof item.code === "string" ? `${item.code}: ` : ""}${message}`;
};

export const listTags = Effect.fn("listTags")(function* (
  options: GlobalOptions
) {
  const result = yield* (yield* TeakClient).tags.list();
  if (options.json) {
    return yield* print(result, options);
  }
  yield* printList(formatTagRows(result.items), "No tags yet.", options);
});

export const showCard = Effect.fn("showCard")(function* (
  id: string,
  options: GlobalOptions
) {
  const card = yield* (yield* TeakClient).cards.get(id);
  yield* print(options.json ? card : formatDetail(card), options);
});

const readContentOption = (value: string | undefined) =>
  value === "-" ? readStdin : Effect.succeed(value);

export const updateCard = Effect.fn("updateCard")(function* (
  id: string,
  options: GlobalOptions & {
    addColor?: string[];
    content?: string;
    notes?: string;
    removeColor?: string[];
    tags?: string;
    title?: string;
    url?: string;
  }
) {
  const content = yield* readContentOption(options.content);
  const card = yield* (yield* TeakClient).cards.update(id, {
    addColors: options.addColor?.length ? options.addColor : undefined,
    removeColors: options.removeColor?.length ? options.removeColor : undefined,
    content,
    metadataTitle: options.title,
    notes: options.notes,
    tags: parseTags(options.tags),
    url: options.url,
  });
  yield* printCard(card, options);
});

export const showAuthStatus = Effect.fn("showAuthStatus")(function* (
  options: GlobalOptions
) {
  let source = "none";
  if (options.apiKey || process.env.TEAK_API_KEY) {
    source = "api-key";
  } else if (readCredentials(options)) {
    source = process.platform === "darwin" ? "keychain" : "file";
  }
  if (source === "none") {
    return yield* Effect.fail(new TeakApiError("AUTH_REQUIRED"));
  }
  yield* authStatus(options, source);
});

export const listChanges = Effect.fn("listChanges")(function* (
  options: GlobalOptions & {
    cursor?: string;
    limit?: number;
    next?: string;
    since: number;
  }
) {
  const result = yield* (yield* TeakClient).cards.changes({
    cursor: cursorOption(options),
    limit: options.limit,
    since: options.since,
  });
  if (options.json) {
    yield* print(result, options);
  } else {
    yield* printList(
      [
        ...(result.items.length ? [formatCardTable(result.items)] : []),
        ...result.deletedIds.map((id) => `deleted ${id}`),
      ],
      "No changes since then.",
      options
    );
  }
  yield* writeNextPage(result.pageInfo.nextCursor, options);
});

const BULK_OPERATIONS: readonly string[] = BULK_CARD_OPERATIONS;

const readBulkInput = (file: string | undefined) =>
  !file || file === "-"
    ? readStdin
    : Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        return yield* fs
          .readFileString(file)
          .pipe(
            Effect.mapError(
              () => new InvalidArgumentError(`no file at ${file}`)
            )
          );
      });

export const runBulk = Effect.fn("runBulk")(function* (
  operation: string,
  options: GlobalOptions & { dryRun?: boolean; file?: string }
) {
  const refuse = (message: string) =>
    Effect.fail(new InvalidArgumentError(message));
  if (!BULK_OPERATIONS.includes(operation)) {
    return yield* refuse(
      `operation must be one of: ${BULK_OPERATIONS.join(", ")}`
    );
  }
  const items = bulkItems(
    readJson<unknown>(yield* readBulkInput(options.file))
  );
  if (!items) {
    return yield* refuse('bulk input must be a JSON array or {"items": [...]}');
  }
  if (items.length === 0 || items.length > PUBLIC_API_MAX_BULK_ITEMS) {
    return yield* refuse(
      `bulk input must have 1 to ${PUBLIC_API_MAX_BULK_ITEMS} items`
    );
  }
  if (options.dryRun) {
    const problems = items.flatMap((item, index) => {
      const message = bulkItemProblem(operation as BulkCardsOperation, item);
      return message ? [{ code: "INVALID_INPUT", index, message }] : [];
    });
    const noun = items.length === 1 ? "item" : "items";
    if (options.json) {
      yield* print(
        { dryRun: true, items: items.length, operation, problems },
        options
      );
    } else if (problems.length === 0) {
      yield* print(
        `Would run ${operation} on ${items.length} ${noun}; each has the fields it needs. Nothing changed.`,
        options
      );
    } else {
      yield* stderr(
        `${[
          ...problems.map(
            (problem) =>
              `[${problem.index}] ${problem.code}: ${problem.message}`
          ),
          `${problems.length} of ${items.length} ${noun} would fail. Nothing changed.`,
        ].join("\n")}\n`
      );
    }
    if (problems.length > 0) {
      yield* setExitCode(EXIT.usage);
    }
    return;
  }
  const result = yield* (yield* TeakClient).cards.bulk(
    operation as BulkCardsOperation,
    items,
    { idempotencyKey: `teak-cli-${randomUUID()}` }
  );
  if (result.summary.failed > 0) {
    yield* setExitCode(EXIT.api);
  }
  if (options.json) {
    return yield* print(result, options);
  }
  const lines = result.results.map((item, index) => ({
    failed: (item as { status?: unknown } | null)?.status !== "success",
    line: formatBulkResult(item, index),
  }));
  const done = lines.filter((item) => !item.failed);
  if (done.length > 0) {
    yield* print(done.map((item) => item.line).join("\n"), options);
  }
  yield* stderr(
    `${[
      ...lines.filter((item) => item.failed).map((item) => item.line),
      `${result.summary.succeeded} of ${result.summary.total} items done${result.summary.failed > 0 ? `; ${result.summary.failed} failed` : ""}.`,
      ...((result.failedIds ?? []).length > 0
        ? [
            `Retry just the failed cards (${result.failedIds.join(" ")}) with their items in a new file.`,
          ]
        : []),
    ]
      .filter(Boolean)
      .join("\n")}\n`
  );
});
