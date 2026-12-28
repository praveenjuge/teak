import { randomUUID } from "node:crypto";
import {
  BULK_CARD_OPERATIONS,
  PUBLIC_API_MAX_BULK_ITEMS,
} from "@teak/api/contract";
import { bulkItemProblem } from "@teak/shared/cards/bulkItems";
import { FOLDER_ERROR_MESSAGES } from "@teak/shared/cards/folders";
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
import { findCardIdHint, InvalidArgumentError } from "./errors";
import { addCard, readStdin } from "./files";
import {
  formatCardLines,
  formatCardTable,
  formatCreated,
  formatDetail,
  formatTagRows,
} from "./format";
import { text } from "./i18n";
import { authStatus, collectPages, resolveFolder } from "./library";
import {
  cursorOption,
  MAX_ALL_CARDS,
  queryOptions,
  warnRenamedCursor,
} from "./options";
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

type ListMode = "list" | "search" | "favorites" | "pinned" | "similar";

export const listingJson = <T extends object>(
  page: T,
  seed: number | undefined
): T | (T & { seed: number }) =>
  seed === undefined ? page : { ...page, seed };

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
  let kind = mode;
  if (mode === "list" && options.similarTo) {
    kind = "similar";
  } else if (mode === "list" && options.favorited === true) {
    kind = "favorites";
  }
  if (kind === "search" || hasFilters(options)) {
    return kind === "search" && !hasFilters({ ...options, query: undefined })
      ? text("list.empty.search")
      : text("list.empty.filters");
  }
  if (kind === "favorites") {
    return text("list.empty.favorites");
  }
  if (kind === "similar") {
    return text("list.empty.similar");
  }
  return options.trashed === true
    ? text("list.empty.trash")
    : text("list.empty.cards");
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
  yield* warnRenamedCursor(options);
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
    if (page.didYouMean) {
      yield* stderr(
        `${text("list.didYouMean", { suggestion: page.didYouMean })}\n`
      );
    }
  }
  if (stoppedEarly && !options.json) {
    yield* stderr(`${text("list.stoppedAt", { count: MAX_ALL_CARDS })}\n`);
  }
  yield* writeNextPage(page.pageInfo.nextCursor, options);
  if (!options.json && page.similarity && page.similarity !== "ok") {
    yield* stderr(
      page.similarity === "pending"
        ? `${text("list.similar.pending")}\n`
        : `${text("list.similar.missing")}\n`
    );
  }
  if (!options.json && meaningSearchSkipped(page, options)) {
    yield* stderr("mode: keyword\n");
  }
  if (!options.json && relevanceUnscored(page, options)) {
    yield* stderr("relevance: unranked\n");
  }
});

export const writeNextPage = (cursor: string | null, options: GlobalOptions) =>
  !options.json && cursor !== null
    ? stderr(`${text("list.nextPage", { cursor })}\n`)
    : Effect.void;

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
    ? text("cards.savePdf.saved", { id: saved.cardId })
    : text("cards.savePdf.already", { id: saved.cardId });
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
  yield* printTip(text("cards.create.openTip", { id: result.cardId }), options);
});

/**
 * Splits a bulk run's failed card ids into ones worth retrying and ones the
 * API didn't find: a mistyped id fails the same way every time.
 */
const bulkRetry = (
  result: { failedIds?: readonly string[]; results: readonly unknown[] },
  items: readonly unknown[]
) => {
  const missing = new Set<string>();
  for (const [position, value] of result.results.entries()) {
    const item = (value ?? {}) as {
      code?: unknown;
      error?: unknown;
      index?: unknown;
    };
    // A folder operation's missing folder is NOT_FOUND too, but its card exists.
    if (
      item.code !== "NOT_FOUND" ||
      item.error === FOLDER_ERROR_MESSAGES.NOT_FOUND
    ) {
      continue;
    }
    const index =
      Number.isInteger(item.index) && (item.index as number) >= 0
        ? (item.index as number)
        : position;
    const cardId = (items.at(index) as { cardId?: unknown } | null)?.cardId;
    if (typeof cardId === "string" && cardId) {
      missing.add(cardId);
    }
  }
  const retry = (result.failedIds ?? []).filter((id) => !missing.has(id));
  return { missing, retry };
};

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
      item.resaved === true ? ` ${text("cards.bulk.resaved")}` : "";
    return `[${index}] ${String(item.cardId ?? "ok")}${resaved}`;
  }
  const message =
    typeof item.error === "string" ? item.error : text("common.failed");
  return `[${index}] ${typeof item.code === "string" ? `${item.code}: ` : ""}${message}`;
};

export const listTags = Effect.fn("listTags")(function* (
  options: GlobalOptions
) {
  const result = yield* (yield* TeakClient).tags.list();
  if (options.json) {
    return yield* print(result, options);
  }
  yield* printList(formatTagRows(result.items), text("tags.none"), options);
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
    check?: string[];
    content?: string;
    notes?: string;
    removeColor?: string[];
    tags?: string;
    title?: string;
    uncheck?: string[];
    url?: string;
  }
) {
  const content = yield* readContentOption(options.content);
  const tasks = [
    ...(options.check ?? []).map((name) => ({ checked: true, text: name })),
    ...(options.uncheck ?? []).map((name) => ({ checked: false, text: name })),
  ];
  const card = yield* (yield* TeakClient).cards.update(id, {
    addColors: options.addColor?.length ? options.addColor : undefined,
    removeColors: options.removeColor?.length ? options.removeColor : undefined,
    content,
    metadataTitle: options.title,
    notes: options.notes,
    tags: parseTags(options.tags),
    tasks: tasks.length ? tasks : undefined,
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
  } else if (yield* readCredentials(options)) {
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
  yield* warnRenamedCursor(options);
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
      text("cards.changes.none"),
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
              () => new InvalidArgumentError(text("files.noFileAt", { file }))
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
      text("cards.bulk.operationOneOf", {
        operations: BULK_OPERATIONS.join(", "),
      })
    );
  }
  const items = bulkItems(
    readJson<unknown>(yield* readBulkInput(options.file))
  );
  if (!items) {
    return yield* refuse(
      text("cards.bulk.badInput", { shape: '{"items": [...]}' })
    );
  }
  if (items.length === 0 || items.length > PUBLIC_API_MAX_BULK_ITEMS) {
    return yield* refuse(
      text("cards.bulk.itemCount", { max: PUBLIC_API_MAX_BULK_ITEMS })
    );
  }
  if (options.dryRun) {
    const problems = items.flatMap((item, index) => {
      const message = bulkItemProblem(operation as BulkCardsOperation, item);
      return message ? [{ code: "INVALID_INPUT", index, message }] : [];
    });
    if (options.json) {
      yield* print(
        { dryRun: true, items: items.length, operation, problems },
        options
      );
    } else if (problems.length === 0) {
      yield* print(
        text("cards.bulk.dryRunOk", { operation, count: items.length }),
        options
      );
    } else {
      yield* stderr(
        `${[
          ...problems.map(
            (problem) =>
              `[${problem.index}] ${problem.code}: ${problem.message}`
          ),
          text("cards.bulk.dryRunProblems", {
            problems: problems.length,
            count: items.length,
          }),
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
  const { missing, retry } = bulkRetry(result, items);
  const done = lines.filter((item) => !item.failed);
  if (done.length > 0) {
    yield* print(done.map((item) => item.line).join("\n"), options);
  }
  yield* stderr(
    `${[
      ...lines.filter((item) => item.failed).map((item) => item.line),
      result.summary.failed > 0
        ? text("cards.bulk.summaryFailed", {
            done: result.summary.succeeded,
            total: result.summary.total,
            failed: result.summary.failed,
          })
        : text("cards.bulk.summary", {
            done: result.summary.succeeded,
            total: result.summary.total,
          }),
      ...(retry.length > 0
        ? [text("cards.bulk.retry", { ids: retry.join(" ") })]
        : []),
      ...(missing.size > 0 ? [findCardIdHint()] : []),
    ]
      .filter(Boolean)
      .join("\n")}\n`
  );
});
