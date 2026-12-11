import { randomUUID } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline";
import { isSupportedLocale, LOCALE_NAMES } from "@teak/i18n/locales";
import { MAX_FOLDER_CARD_IDS } from "@teak/shared/folders";
import { PUBLIC_API_MAX_BULK_ITEMS } from "@teak/shared/publicApiContract";
import {
  THUMBNAIL_ERROR_MESSAGES,
  THUMBNAIL_MAX_BYTES,
  toThumbnailMimeType,
} from "@teak/shared/thumbnails";
import { Effect, FileSystem, Option, Stream } from "effect";
import {
  type BulkCardsOperation,
  type CardContentKind,
  type CardsPage,
  type ExportJob,
  type Folder,
  type FolderColor,
  type FolderRuleRun,
  type Highlight,
  type LatestExport,
  type TagOperation,
  TeakApiError,
  type TeakApiErrorCode,
} from "teak-sdk";
import { TeakClient, type TeakEffectClient } from "teak-sdk/effect";
import {
  CliError,
  ConfirmationRequiredError,
  InvalidArgumentError,
} from "./errors";
import {
  checkedOutput,
  fetchBytes,
  fileSize,
  mimeFor,
  refuseExisting,
  writeNewFile,
  writeSaved,
} from "./files";
import { formatCardLinks } from "./format";
import { canPrompt, showsProgress } from "./mode";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  formatDuration,
  MAX_ALL_CARDS,
} from "./options";
import {
  browse,
  type ClientOptions,
  clearProgress,
  EXIT,
  exitCodeFor,
  type GlobalOptions,
  print,
  printList,
  printTip,
  setExitCode,
  setProgressShown,
  stderr,
  waiting,
} from "./runtime";
import { terminalText } from "./terminal";

const mergeSearchMode = (
  listing: CardsPage["searchMode"],
  page: CardsPage["searchMode"]
) => (page === "keyword" ? "keyword" : listing);

/**
 * The first page of a listing, or with `all` every page up to `maxItems`
 * cards, read from the SDK's page stream.
 */
export const collectPages = <E, R>(
  pages: Stream.Stream<CardsPage, E, R>,
  all: boolean,
  maxItems = MAX_ALL_CARDS
): Effect.Effect<CardsPage, E, R> =>
  Effect.gen(function* () {
    let count = 0;
    // The stream stops at the page that reaches the cap, so no page past
    // it is asked for.
    const read = yield* pages.pipe(
      Stream.takeUntil((page) => {
        count += page.items.length;
        return !all || count >= maxItems;
      }),
      Stream.runCollect
    );
    return mergePages(Array.from(read), all);
  });

const mergePages = (pages: readonly CardsPage[], all: boolean): CardsPage => {
  const [first] = pages;
  const items = pages.flatMap((page) => page.items);
  if (!(first && all)) {
    return first ?? { items, pageInfo: { hasMore: false, nextCursor: null } };
  }
  const cursor = pages.at(-1)?.pageInfo.nextCursor ?? null;
  let searchMode: CardsPage["searchMode"];
  for (const page of pages) {
    searchMode = mergeSearchMode(
      searchMode ?? page.searchMode,
      page.searchMode
    );
  }
  return {
    items,
    // Stopped at the cap: the listing says it isn't complete and where to go on.
    pageInfo: { hasMore: cursor !== null, nextCursor: cursor },
    ...(searchMode ? { searchMode } : {}),
    ...(first.relevanceRanked === undefined
      ? {}
      : { relevanceRanked: first.relevanceRanked }),
    ...(first.similarity ? { similarity: first.similarity } : {}),
  };
};

// A (y/N) question on stderr; stopping the command closes it.
const confirm = (question: string) =>
  Effect.callback<boolean>((resume) => {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    // Ctrl+C at the question stops the command like anywhere else.
    prompt.on("SIGINT", () => {
      prompt.close();
      process.kill(process.pid, "SIGINT");
    });
    prompt.question(`${terminalText(question)} (y/N) `, (answer) => {
      prompt.close();
      resume(Effect.succeed(/^y(es)?$/i.test(answer.trim())));
    });
    return Effect.sync(() => prompt.close());
  });

/**
 * Every command that can't be undone asks first. `--yes` answers the
 * question; where no one can answer it, the command stops and says to add
 * --yes, rather than going ahead.
 */
export const confirmed = <E = never, R = never>(
  question: string | Effect.Effect<string, E, R>,
  refusal: string,
  options: { yes?: boolean }
): Effect.Effect<boolean, E | ConfirmationRequiredError, R> => {
  if (options.yes) {
    return Effect.succeed(true);
  }
  if (!canPrompt()) {
    return Effect.fail(new ConfirmationRequiredError(refusal));
  }
  return Effect.flatMap(
    typeof question === "string" ? Effect.succeed(question) : question,
    confirm
  );
};

interface CardFailure {
  error: unknown;
  id: string;
}

/** Runs `run` on each id in turn, keeping going past failures. */
const eachCard = <E, R>(
  ids: string[],
  run: (id: string) => Effect.Effect<unknown, E, R>
) =>
  Effect.gen(function* () {
    const succeeded: string[] = [];
    const failed: CardFailure[] = [];
    for (const id of ids) {
      yield* run(id).pipe(
        Effect.match({
          onFailure: (error) => failed.push({ error, id }),
          onSuccess: () => succeeded.push(id),
        })
      );
    }
    return { failed, succeeded };
  });

/**
 * Runs one bulk operation over the ids, a hundred at a time, and sorts out
 * which worked: the same report `eachCard` gives, in one request per hundred.
 */
const bulkEach = (
  api: TeakEffectClient,
  operation: BulkCardsOperation,
  ids: string[]
) =>
  Effect.gen(function* () {
    const succeeded: string[] = [];
    const failed: CardFailure[] = [];
    for (
      let start = 0;
      start < ids.length;
      start += PUBLIC_API_MAX_BULK_ITEMS
    ) {
      const chunk = ids.slice(start, start + PUBLIC_API_MAX_BULK_ITEMS);
      const answer = yield* api.cards
        .bulk(
          operation,
          chunk.map((cardId) => ({ cardId })),
          { idempotencyKey: `teak-cli-${randomUUID()}` }
        )
        .pipe(Effect.result);
      if (answer._tag === "Failure") {
        failed.push(...chunk.map((id) => ({ error: answer.failure, id })));
        continue;
      }
      for (const [index, id] of chunk.entries()) {
        const result = answer.success.results.find(
          (entry) => entry.index === index
        );
        if (result?.status === "success") {
          succeeded.push(id);
        } else {
          failed.push({
            error: new TeakApiError(
              ((result?.status === "error" && result.code) ||
                "REQUEST_FAILED") as TeakApiErrorCode,
              result?.status === "error" ? result.error : undefined
            ),
            id,
          });
        }
      }
    }
    return { failed, succeeded };
  });

const failureMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const failureJson = ({ error, id }: CardFailure) => ({
  code: error instanceof TeakApiError ? error.code : "REQUEST_FAILED",
  id,
  message: failureMessage(error),
});

// Quotes an argument for a command people can paste back into a shell.
export const shellArg = (value: string) =>
  /^[\w.:/@%+=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

interface BatchReport {
  /** What the items are, for the summary: "cards", "folders", "highlights". */
  noun: string;
  /** The command, after `teak`, that tries the failed items again. */
  retry: (ids: string[]) => string;
  total: number;
}

/**
 * Every command that acts on several items reports the same way: what worked
 * on stdout, each failure on stderr, then how many failed and the command that
 * retries just those. JSON carries the same `summary` as `cards bulk`.
 */
const writeBatch = (
  output: unknown,
  failed: CardFailure[],
  options: GlobalOptions,
  report: BatchReport
) =>
  Effect.gen(function* () {
    const summary = {
      failed: failed.length,
      succeeded: report.total - failed.length,
      total: report.total,
    };
    if (options.json) {
      yield* print({ ...(output as object), summary }, options);
    } else if (output !== "") {
      yield* print(output, options);
    }
    if (failed.length === 0) {
      return;
    }
    if (!options.json) {
      yield* stderr(
        `${[
          ...failed.map(({ error, id }) =>
            terminalText(`${id}: ${failureMessage(error)}`)
          ),
          `${summary.succeeded} of ${summary.total} ${report.noun} done; ${summary.failed} failed.`,
          `Retry the failed ones: teak${targetFlags(options)} ${report.retry(failed.map(({ id }) => id))}`,
        ].join("\n")}\n`
      );
    }
    yield* setExitCode(exitCodeFor(failed[0]?.error));
  });

// A retry goes to the same deployment and account as the run it repeats. The
// key itself never appears: a quoted placeholder (unquoted, a shell would
// read <API_KEY> as a redirect) says to pass it again.
const targetFlags = (options: GlobalOptions) => {
  const url = options.apiUrl ? ` --api-url ${shellArg(options.apiUrl)}` : "";
  const key = options.apiKey ? " --api-key '<API_KEY>'" : "";
  return `${url}${key}`;
};

const retryWith =
  (command: string, suffix = "") =>
  (ids: string[]) =>
    `${command} ${ids.map(shellArg).join(" ")}${suffix}`;

export const deleteCards = Effect.fn("deleteCards")(function* (
  ids: string[],
  options: GlobalOptions & { permanent?: boolean; yes?: boolean }
) {
  const noun = ids.length === 1 ? "this card" : `these ${ids.length} cards`;
  if (
    options.permanent &&
    !(yield* confirmed(
      `Delete ${noun} forever? This can't be undone.`,
      "--permanent can't be undone; add --yes to confirm",
      options
    ))
  ) {
    return yield* print(
      options.json ? { deletedIds: [] } : "Nothing deleted.",
      options
    );
  }
  const api = yield* TeakClient;
  // Only a card in Trash can be deleted forever, so every card goes there
  // first; one already in Trash stays.
  const trashed = yield* bulkEach(api, "delete", ids);
  const forever = options.permanent
    ? yield* eachCard(trashed.succeeded, (id) =>
        api.cards.delete(id, { permanent: true })
      )
    : trashed;
  const failed = [
    ...trashed.failed,
    ...(options.permanent ? forever.failed : []),
  ];
  const succeeded = forever.succeeded;
  const done = options.permanent
    ? (id: string) => `Deleted ${id} forever`
    : (id: string) => `Moved ${id} to Trash. Undo with: teak restore ${id}`;
  yield* writeBatch(
    options.json
      ? {
          deletedIds: succeeded,
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          permanent: Boolean(options.permanent),
        }
      : succeeded.map(done).join("\n"),
    failed,
    options,
    {
      noun: "cards",
      retry: retryWith("rm", options.permanent ? " --permanent --yes" : ""),
      total: ids.length,
    }
  );
});

export const restoreCards = Effect.fn("restoreCards")(function* (
  ids: string[],
  options: GlobalOptions
) {
  const { failed, succeeded } = yield* bulkEach(
    yield* TeakClient,
    "restore",
    ids
  );
  yield* writeBatch(
    options.json
      ? {
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          restoredIds: succeeded,
        }
      : succeeded.map((id) => `Restored ${id}`).join("\n"),
    failed,
    options,
    { noun: "cards", retry: retryWith("restore"), total: ids.length }
  );
});

export const setCardsArchived = Effect.fn("setCardsArchived")(function* (
  ids: string[],
  isArchived: boolean,
  options: GlobalOptions
) {
  const { failed, succeeded } = yield* bulkEach(
    yield* TeakClient,
    isArchived ? "archive" : "unarchive",
    ids
  );
  yield* writeBatch(
    options.json
      ? {
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          [isArchived ? "archivedIds" : "unarchivedIds"]: succeeded,
        }
      : succeeded
          .map((id) =>
            isArchived ? `Archived ${id}` : `Returned ${id} to the library`
          )
          .join("\n"),
    failed,
    options,
    {
      noun: "cards",
      retry: retryWith(isArchived ? "archive" : "unarchive"),
      total: ids.length,
    }
  );
});

const refuse = (message: string) =>
  Effect.fail(new InvalidArgumentError(message));

export const setCardThumbnail = Effect.fn("setCardThumbnail")(function* (
  id: string,
  file: string | undefined,
  options: GlobalOptions & { reset?: boolean }
) {
  const api = yield* TeakClient;
  if (options.reset) {
    if (file) {
      return yield* refuse("pass an image file or --reset, not both");
    }
    const card = yield* api.cards.resetThumbnail(id);
    return yield* print(
      options.json ? card : `${id} shows its original image`,
      options
    );
  }
  if (!file) {
    return yield* refuse("pass an image file, or --reset");
  }
  const size = yield* fileSize(file);
  if (Option.isNone(size)) {
    return yield* refuse(`no file at ${file}`);
  }
  const mimeType = toThumbnailMimeType(mimeFor(file));
  if (!mimeType) {
    return yield* refuse(THUMBNAIL_ERROR_MESSAGES.unsupported);
  }
  if (size.value > THUMBNAIL_MAX_BYTES) {
    return yield* refuse(THUMBNAIL_ERROR_MESSAGES.tooLarge);
  }
  const fs = yield* FileSystem.FileSystem;
  const card = yield* api.cards.setThumbnail(
    id,
    (yield* fs.readFile(file)).slice(),
    mimeType
  );
  yield* print(options.json ? card : `Replaced the image of ${id}`, options);
});

export const refreshCards = Effect.fn("refreshCards")(function* (
  ids: string[],
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  const { failed, succeeded } = yield* eachCard(ids, (id) =>
    api.cards.refresh(id)
  );
  yield* writeBatch(
    options.json
      ? {
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          queuedIds: succeeded,
        }
      : succeeded
          .map((id) => `Refreshing ${id}. Check it with: teak cards get ${id}`)
          .join("\n"),
    failed,
    options,
    { noun: "cards", retry: retryWith("refresh"), total: ids.length }
  );
});

export const findDuplicateCard = Effect.fn("findDuplicateCard")(function* (
  url: string,
  options: GlobalOptions
) {
  const cardId = yield* (yield* TeakClient).cards.duplicate(url);
  if (!cardId) {
    return yield* Effect.fail(
      new TeakApiError("NOT_FOUND", "No card saves this URL")
    );
  }
  yield* print(options.json ? { cardId } : cardId, options);
});

export const CONTENT_KINDS: readonly CardContentKind[] = [
  "article",
  "document",
  "transcript",
  "content",
];

export const showCardContent = Effect.fn("showCardContent")(function* (
  id: string,
  options: GlobalOptions & { kind?: CardContentKind }
) {
  const content = yield* (yield* TeakClient).cards.content(
    id,
    options.kind ? { kind: options.kind } : undefined
  );
  yield* print(options.json ? content : content.text, options);
  if (options.json || !content.truncated) {
    return;
  }
  let note =
    "Teak keeps the first 500 pages and 524,288 characters of a document; this one is longer.\n";
  if (Array.from(content.text).length < content.charCount) {
    note =
      "Only the start of this document's text could be read; try again later for all of it.\n";
  } else if (content.kind === "article") {
    note =
      "Teak keeps the first 524,288 characters of an article; this one is longer.\n";
  }
  yield* stderr(note);
});

export const showCardLinks = Effect.fn("showCardLinks")(function* (
  id: string,
  options: GlobalOptions
) {
  const links = yield* (yield* TeakClient).cards.links(id);
  yield* print(options.json ? links : formatCardLinks(links), options);
});

export const openCard = Effect.fn("openCard")(function* (
  id: string,
  options: GlobalOptions
) {
  const card = yield* (yield* TeakClient).cards.get(id);
  const opened = yield* browse(card.appUrl);
  yield* print(
    options.json ? { appUrl: card.appUrl, opened } : card.appUrl,
    options
  );
  if (!(opened || options.json)) {
    yield* stderr(
      "Couldn't open a browser here. Open the link above to see the card.\n"
    );
  }
});

export const downloadCard = Effect.fn("downloadCard")(function* (
  id: string,
  options: GlobalOptions & { force?: boolean; output?: string }
) {
  const output = yield* checkedOutput(options.output, options);
  const card = yield* (yield* TeakClient).cards.get(id);
  if (!card.fileUrl) {
    return yield* refuse("This card has no file to download");
  }
  // Only an explicit -o - means stdout: a file that is itself named "-"
  // saves as ./-.
  const name = path.basename(card.fileName || `${card.id}.bin`);
  const target = output || (name === "-" ? `.${path.sep}-` : name);
  if (target !== "-") {
    yield* refuseExisting(target, options.force);
  }
  yield* writeNewFile(target, yield* fetchBytes(card.fileUrl), options.force);
  yield* writeSaved(target, options);
});

const planLine = (me: Effect.Success<ReturnType<TeakEffectClient["me"]>>) =>
  me.plan === "pro"
    ? `Pro plan · ${me.cardCount} cards`
    : `Free plan · ${me.cardCount} of ${me.cardLimit} cards`;

const languageLine = (locale: string) =>
  `Language: ${isSupportedLocale(locale) ? LOCALE_NAMES[locale].native : locale}`;

export const whoami = Effect.fn("whoami")(function* (options: GlobalOptions) {
  const me = yield* (yield* TeakClient).me();
  const lines = [me.email, planLine(me)];
  if (me.locale) {
    lines.push(languageLine(me.locale));
  }
  yield* print(options.json ? me : lines.join("\n"), options);
});

export const authStatus = Effect.fn("authStatus")(function* (
  options: GlobalOptions,
  source: string
) {
  const me = yield* (yield* TeakClient).me();
  yield* print(
    options.json
      ? { source, status: "ok", email: me.email }
      : `Signed in as ${me.email} via ${source}.`,
    options
  );
});

export const editTags = Effect.fn("editTags")(function* (
  id: string,
  names: string[],
  mode: "add" | "remove",
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  // Tags keep the case they're typed in, as `add --tags` saves them; only
  // the comparison ignores case.
  const typed = names.map((name) => name.trim()).filter(Boolean);
  const wanted = typed.map((name) => name.toLowerCase());
  const card = yield* api.cards.get(id);
  const isWanted = (tag: string) => wanted.includes(tag.toLowerCase());
  const has = new Set(card.tags.map((tag) => tag.toLowerCase()));
  const update: { removeAiTags?: string[]; tags: string[] } =
    mode === "add"
      ? {
          tags: [
            ...card.tags,
            ...typed.filter((tag) => {
              const key = tag.toLowerCase();
              if (has.has(key)) {
                return false;
              }
              has.add(key);
              return true;
            }),
          ],
        }
      : {
          tags: card.tags.filter((tag) => !isWanted(tag)),
          removeAiTags: card.aiTags.filter(isWanted),
        };
  if (mode === "remove" && update.removeAiTags?.length === 0) {
    update.removeAiTags = undefined;
  }
  const updated = yield* api.cards.update(id, update);
  yield* print(
    options.json
      ? updated
      : [
          `tags: ${updated.tags.join(", ") || "(none)"}`,
          `ai tags: ${updated.aiTags.join(", ") || "(none)"}`,
        ].join("\n"),
    options
  );
});

const describeExport = (latest: LatestExport) => {
  const { job } = latest;
  if (!job) {
    return "No exports yet. Start one with: teak export";
  }
  const lines = [`Export ${job.id}: ${job.status}`];
  if (job.status === "pending" || job.status === "running") {
    lines.push(
      job.processedCount
        ? `${job.processedCount} cards processed${job.stage ? ` (${job.stage})` : ""}`
        : "Starting…"
    );
  }
  if (job.cardCount !== null) {
    lines.push(`${job.cardCount} cards, ${job.filesIncluded ?? 0} files`);
  }
  if (job.downloadUrl && job.expiresAt) {
    lines.push(
      `Ready until ${new Date(job.expiresAt).toLocaleString()}. Download with: teak export download`
    );
  }
  if (!latest.canStartNew && latest.nextAvailableAt) {
    lines.push(
      `Next export available ${new Date(latest.nextAvailableAt).toLocaleString()}`
    );
  }
  return lines.join("\n");
};

const CHECK_EXPORT = "Check on it with: teak export status";
const EXPORT_KEEPS_GOING = `The export keeps going on Teak. ${CHECK_EXPORT}`;

const isActive = (job: ExportJob | null) =>
  job?.status === "pending" || job?.status === "running";

/**
 * Shows a wait's progress on one line of stderr while it runs, for a person
 * at a terminal, and clears it after.
 */
const progressLine = <T, A, E, R>(
  describe: (value: T) => string | null,
  wait: (onProgress?: (value: T) => void) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> => {
  if (!showsProgress()) {
    return wait();
  }
  return wait((value) => {
    const line = describe(value);
    if (line) {
      process.stderr.write(`\r\x1b[K${terminalText(line)}`);
      setProgressShown(true);
    }
  }).pipe(Effect.ensuring(Effect.sync(clearProgress)));
};

/** The SDK's wait options from the CLI's flags: 10 minutes unless --timeout. */
const waitOptions = (
  options: { intervalMs?: number; timeout?: number },
  timedOut: (waited: string) => CliError
) => {
  const timeoutMs = options.timeout ?? DEFAULT_WAIT_TIMEOUT_MS;
  return {
    intervalMs: options.intervalMs,
    timedOut: () => timedOut(formatDuration(timeoutMs)),
    timeoutMs,
  };
};

const waitForExport = (
  api: TeakEffectClient,
  intervalMs?: number,
  timeout?: number
) =>
  waiting(
    EXPORT_KEEPS_GOING,
    progressLine(
      (latest: LatestExport) =>
        latest.job?.processedCount
          ? `${latest.job.processedCount} cards processed…`
          : null,
      (onProgress) =>
        api.exports.waitFor({
          ...waitOptions(
            { intervalMs, timeout },
            (waited) =>
              new CliError(
                "TIMEOUT",
                `Stopped waiting after ${waited}. The export keeps going.`,
                { next: CHECK_EXPORT }
              )
          ),
          onProgress,
        })
    )
  );

export const exportStatus = Effect.fn("exportStatus")(function* (
  options: GlobalOptions
) {
  const latest = yield* (yield* TeakClient).exports.latest();
  yield* print(options.json ? latest : describeExport(latest), options);
});

export const downloadExport = Effect.fn("downloadExport")(function* (
  options: GlobalOptions & { force?: boolean; output?: string }
) {
  const output = yield* checkedOutput(options.output, options);
  const { job } = yield* (yield* TeakClient).exports.latest();
  if (!job?.downloadUrl) {
    return yield* refuse(
      "No export is ready to download. Check with: teak export status"
    );
  }
  const target =
    output ||
    `teak-export-${new Date(job.createdAt).toISOString().slice(0, 10)}.zip`;
  yield* writeNewFile(
    target,
    yield* fetchBytes(job.downloadUrl),
    options.force
  );
  yield* writeSaved(target, options);
});

export const startExport = Effect.fn("startExport")(function* (
  options: ClientOptions & {
    force?: boolean;
    intervalMs?: number;
    output?: string;
    timeout?: number;
    wait?: boolean;
  }
) {
  yield* checkedOutput(options.output, options);
  const api = yield* TeakClient;
  yield* api.exports.start().pipe(
    Effect.catchTag("TeakApiError", (error) => {
      // One already running is the one to wait for.
      if (error.code === "CONFLICT") {
        return Effect.void;
      }
      if (error.code !== "RATE_LIMITED") {
        return Effect.fail(error);
      }
      return Effect.flatMap(api.exports.latest(), (latest) =>
        Effect.fail(
          new TeakApiError(
            "RATE_LIMITED",
            `You can start one export every 7 days.\n${describeExport(latest)}`,
            { retryAt: error.retryAt, status: error.status }
          )
        )
      );
    })
  );
  const latest =
    options.wait || options.output
      ? yield* waitForExport(api, options.intervalMs, options.timeout)
      : yield* api.exports.latest();
  if (options.output && latest.job?.downloadUrl) {
    return yield* downloadExport(options);
  }
  if (options.output === "-") {
    // stdout was to carry the ZIP, so the export's state goes to stderr.
    yield* stderr(`${describeExport(latest)}\n`);
  } else {
    yield* print(options.json ? latest : describeExport(latest), options);
  }
  if (options.output || (options.wait && latest.job?.status !== "ready")) {
    yield* setExitCode(EXIT.api);
  } else if (!options.wait && isActive(latest.job)) {
    yield* printTip(
      "Wait for it with: teak export --wait, or save it when ready with: teak export download",
      options
    );
  }
});

export const resolveFolder = Effect.fn("resolveFolder")(function* (
  api: TeakEffectClient,
  ref: string
) {
  const wanted = ref.trim();
  const { items } = yield* api.folders.list();
  const match =
    items.find((folder) => folder.id === wanted) ??
    items.find((folder) => folder.name.toLowerCase() === wanted.toLowerCase());
  if (!match) {
    return yield* Effect.fail(
      new TeakApiError("NOT_FOUND", `Folder not found: ${ref}`)
    );
  }
  return match;
});

export const formatFolderRules = (folder: Folder): string[] => {
  const parts: string[] = [];
  if (folder.rules?.autoTags.length) {
    parts.push(`adds tags: ${folder.rules.autoTags.join(", ")}`);
  }
  if (folder.rules?.autoFile) {
    parts.push(
      `files: ${folder.rules.autoFile.query}${folder.rules.autoFile.enabled ? "" : " (paused)"}`
    );
  }
  return parts;
};

export const formatFolderLine = (folder: Folder) =>
  [
    folder.id,
    (folder.kind === "smart" ? "-" : String(folder.cardCount)).padStart(4),
    folder.color ? `${folder.name} (${folder.color})` : folder.name,
    ...(folder.kind === "smart" ? [`smart: ${folder.query ?? ""}`] : []),
    ...formatFolderRules(folder),
  ].join("  ");

export const formatRuleRun = (run: FolderRuleRun) =>
  [
    `Rule run ${run.id}: ${run.status}`,
    `filed ${cardsLabel(run.filedCount)}, tagged ${cardsLabel(run.taggedCount)}`,
    ...(run.canUndo ? ["(can be undone)"] : []),
  ].join("  ");

const waitForRuleRun = (
  api: TeakEffectClient,
  folder: Pick<Folder, "id" | "name">,
  started: FolderRuleRun,
  options: { intervalMs?: number; timeout?: number }
) => {
  const check = `Check on it with: teak folders rule-run ${shellArg(folder.name)} ${started.id}`;
  return waiting(
    `The rule run keeps going on Teak. ${check}`,
    progressLine(
      (run: FolderRuleRun) =>
        `Filed ${cardsLabel(run.filedCount)}, tagged ${cardsLabel(run.taggedCount)}…`,
      (onProgress) =>
        api.folders.waitForRuleRun(folder.id, started, {
          ...waitOptions(
            options,
            (waited) =>
              new CliError(
                "TIMEOUT",
                `Stopped waiting after ${waited}. The rule run keeps going.`,
                { next: check }
              )
          ),
          onProgress,
        })
    )
  );
};

export interface FolderRuleOptions {
  autoFile?: string | false;
  autoTag?: string[];
  autoTags?: false;
  pause?: boolean;
  resume?: boolean;
}

const ruleInput = (options: FolderRuleOptions) => ({
  ...(options.autoTag === undefined ? {} : { autoTags: options.autoTag }),
  ...(options.autoTags === false ? { autoTags: [] } : {}),
  ...(options.autoFile === undefined
    ? {}
    : { autoFileQuery: options.autoFile === false ? null : options.autoFile }),
  ...(options.pause ? { autoFileEnabled: false } : {}),
  ...(options.resume ? { autoFileEnabled: true } : {}),
});

export const setFolderRules = Effect.fn("setFolderRules")(function* (
  ref: string,
  options: GlobalOptions &
    FolderRuleOptions & {
      intervalMs?: number;
      timeout?: number;
      wait?: boolean;
    }
) {
  if (options.pause && options.resume) {
    return yield* refuse("choose --pause or --resume, not both");
  }
  const input = ruleInput(options);
  const api = yield* TeakClient;
  const folder = yield* resolveFolder(api, ref);
  if (Object.keys(input).length === 0) {
    return yield* print(
      options.json ? folder : formatFolderLine(folder),
      options
    );
  }
  const updated = yield* api.folders.update(folder.id, input);
  const startedRun =
    updated.ruleRunId && updated.ruleRunId !== folder.ruleRunId
      ? yield* api.folders.getRuleRun(updated.id, updated.ruleRunId)
      : null;
  const run =
    startedRun && options.wait
      ? yield* waitForRuleRun(api, updated, startedRun, options)
      : startedRun;
  yield* print(
    options.json
      ? { folder: updated, ruleRun: run }
      : [formatFolderLine(updated), ...(run ? [formatRuleRun(run)] : [])].join(
          "\n"
        ),
    options
  );
  if (run && !options.wait && run.status === "running") {
    yield* printTip(
      `Check on it with: teak folders rule-run ${shellArg(updated.name)}`,
      options
    );
  }
});

const latestRunId = (folder: Folder, runId?: string) => {
  const id = runId ?? folder.ruleRunId ?? undefined;
  return id
    ? Effect.succeed(id)
    : Effect.fail(
        new TeakApiError("NOT_FOUND", `${folder.name} has no rule run yet`)
      );
};

interface WaitFlags {
  intervalMs?: number;
  timeout?: number;
  wait?: boolean;
}

export const folderRuleRunStatus = Effect.fn("folderRuleRunStatus")(function* (
  ref: string,
  runId: string | undefined,
  options: GlobalOptions & WaitFlags
) {
  const api = yield* TeakClient;
  const folder = yield* resolveFolder(api, ref);
  let run = yield* api.folders.getRuleRun(
    folder.id,
    yield* latestRunId(folder, runId)
  );
  if (options.wait) {
    run = yield* waitForRuleRun(api, folder, run, options);
  }
  yield* print(options.json ? run : formatRuleRun(run), options);
});

export const undoFolderRuleRun = Effect.fn("undoFolderRuleRun")(function* (
  ref: string,
  runId: string | undefined,
  options: GlobalOptions & WaitFlags
) {
  const api = yield* TeakClient;
  const folder = yield* resolveFolder(api, ref);
  let run = yield* api.folders.undoRuleRun(
    folder.id,
    yield* latestRunId(folder, runId)
  );
  if (options.wait) {
    run = yield* waitForRuleRun(api, folder, run, options);
  }
  yield* print(options.json ? run : formatRuleRun(run), options);
});

export const showFolder = Effect.fn("showFolder")(function* (
  ref: string,
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  const folder = yield* api.folders.get((yield* resolveFolder(api, ref)).id);
  yield* print(options.json ? folder : formatFolderLine(folder), options);
});

export const listFolders = Effect.fn("listFolders")(function* (
  options: GlobalOptions
) {
  const result = yield* (yield* TeakClient).folders.list();
  if (options.json) {
    return yield* print(result, options);
  }
  yield* printList(
    result.items.map(formatFolderLine),
    "No folders yet.",
    options
  );
});

export const createFolder = Effect.fn("createFolder")(function* (
  name: string,
  options: GlobalOptions &
    Pick<FolderRuleOptions, "autoFile" | "autoTag"> & {
      color?: FolderColor;
      query?: string;
    }
) {
  const color = options.color ? { color: options.color } : {};
  const rules = ruleInput(options);
  if (options.query !== undefined && Object.keys(rules).length > 0) {
    return yield* refuse(
      "smart folders have no rules; drop --query or the rule options"
    );
  }
  const folder = yield* (yield* TeakClient).folders.create(
    options.query === undefined
      ? { name, ...color, ...rules }
      : { name, ...color, kind: "smart", query: options.query }
  );
  yield* print(options.json ? folder : formatFolderLine(folder), options);
});

export const updateFolder = Effect.fn("updateFolder")(function* (
  ref: string,
  name: string | undefined,
  options: GlobalOptions & { color?: FolderColor | "none"; query?: string }
) {
  if (
    name === undefined &&
    options.color === undefined &&
    options.query === undefined
  ) {
    return yield* refuse("give a new name, --color or --query");
  }
  const api = yield* TeakClient;
  const folder = yield* resolveFolder(api, ref);
  const updated = yield* api.folders.update(folder.id, {
    ...(name === undefined ? {} : { name }),
    ...(options.color === undefined
      ? {}
      : { color: options.color === "none" ? null : options.color }),
    ...(options.query === undefined ? {} : { query: options.query }),
  });
  yield* print(options.json ? updated : formatFolderLine(updated), options);
});

export const deleteFolders = Effect.fn("deleteFolders")(function* (
  refs: string[],
  options: GlobalOptions & { yes?: boolean }
) {
  const what =
    refs.length === 1 ? `folder "${refs[0]}"` : `these ${refs.length} folders`;
  if (
    !(yield* confirmed(
      `Delete ${what}? Its cards are kept. This can't be undone.`,
      "Deleting a folder can't be undone; add --yes to confirm",
      options
    ))
  ) {
    return yield* print(
      options.json ? { deleted: [] } : "Nothing deleted.",
      options
    );
  }
  const api = yield* TeakClient;
  const { failed, succeeded } = yield* eachCard(refs, (ref) =>
    Effect.flatMap(resolveFolder(api, ref), (folder) =>
      api.folders.delete(folder.id)
    )
  );
  yield* writeBatch(
    options.json
      ? {
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          deleted: succeeded,
        }
      : succeeded
          .map((ref) => `Deleted folder ${ref}; its cards are kept`)
          .join("\n"),
    failed,
    options,
    { noun: "folders", retry: retryWith("folders delete"), total: refs.length }
  );
});

export const changeFolderCards = Effect.fn("changeFolderCards")(function* (
  ref: string,
  cardIds: string[],
  action: "add" | "remove",
  options: GlobalOptions
) {
  const api = yield* TeakClient;
  const folder = yield* resolveFolder(api, ref);
  const updatedIds: string[] = [];
  const failedIds: string[] = [];
  const folderLimitIds: string[] = [];
  for (let start = 0; start < cardIds.length; start += MAX_FOLDER_CARD_IDS) {
    const chunk = cardIds.slice(start, start + MAX_FOLDER_CARD_IDS);
    const result =
      action === "add"
        ? yield* api.folders.addCards(folder.id, chunk)
        : yield* api.folders.removeCards(folder.id, chunk);
    updatedIds.push(...result.updatedIds);
    failedIds.push(...result.failedIds);
    folderLimitIds.push(...result.folderLimitIds);
  }
  const verb = action === "add" ? "Added" : "Removed";
  yield* print(
    options.json
      ? { folderId: folder.id, updatedIds, failedIds, folderLimitIds }
      : `${verb} ${updatedIds.length} ${updatedIds.length === 1 ? "card" : "cards"} ${action === "add" ? "to" : "from"} ${folder.name}`,
    options
  );
  if (failedIds.length > 0) {
    const limited = new Set(folderLimitIds);
    if (!options.json) {
      yield* stderr(
        `${failedIds
          .map(
            (id) =>
              `${id}: ${limited.has(id) ? "already in the most folders a card can be in" : "not found"}`
          )
          .join("\n")}\n`
      );
    }
    yield* setExitCode(batchFolderExitCode(failedIds, limited));
  }
});

const batchFolderExitCode = (
  failedIds: string[],
  folderLimitIds: Set<string>
) => {
  const anyNotFound = failedIds.some((id) => !folderLimitIds.has(id));
  return exitCodeFor(
    new TeakApiError(anyNotFound ? "NOT_FOUND" : "FOLDER_LIMIT")
  );
};

const cardsLabel = (count: number) => `${count} card${count === 1 ? "" : "s"}`;

export const describeTagOperation = (operation: TagOperation) => {
  const to = operation.to ?? "";
  if (operation.status === "completed") {
    const done = {
      rename: `Renamed "${operation.from}" to "${to}"`,
      merge: `Merged "${operation.from}" into "${to}"`,
      delete: `Deleted "${operation.from}"`,
    }[operation.kind];
    return `${done} on ${cardsLabel(operation.changed)}.`;
  }
  if (operation.status === "failed") {
    const verb = { rename: "renaming", merge: "merging", delete: "deleting" }[
      operation.kind
    ];
    return `Couldn't finish ${verb} "${operation.from}". ${operation.changed} of ${cardsLabel(operation.total)} changed.`;
  }
  const doing = {
    rename: `Renaming "${operation.from}" to "${to}"`,
    merge: `Merging "${operation.from}" into "${to}"`,
    delete: `Deleting "${operation.from}"`,
  }[operation.kind];
  return `${doing}: ${operation.changed} of ${cardsLabel(operation.total)} changed so far. Check with: teak tags status ${operation.id}`;
};

const waitForTagOperation = (
  api: TeakEffectClient,
  started: TagOperation,
  options: { intervalMs?: number; timeout?: number }
) =>
  waiting(
    `The tag change keeps going on Teak. Check on it with: teak tags status ${started.id}`,
    progressLine(
      (current: TagOperation) =>
        `${current.changed} of ${cardsLabel(current.total)} changed…`,
      (onProgress) =>
        api.tags.waitFor(started, {
          ...waitOptions(
            options,
            (waited) =>
              new CliError(
                "TIMEOUT",
                `Stopped waiting after ${waited}. The tag change keeps going.`,
                { next: `Check on it with: teak tags status ${started.id}` }
              )
          ),
          onProgress,
        })
    )
  );

const reportTagOperation = (operation: TagOperation, options: GlobalOptions) =>
  Effect.andThen(
    print(options.json ? operation : describeTagOperation(operation), options),
    operation.status === "failed" ? setExitCode(EXIT.api) : Effect.void
  );

// How many cards in the library carry a tag, matched ignoring case. The tag
// list counts neither Archive nor Trash, while a tag change covers both, so
// every message that shows this count says so.
const tagCardCount = (api: TeakEffectClient, name: string) =>
  Effect.map(api.tags.list(), ({ items }) => {
    const wanted = name.trim().toLowerCase();
    return items.find((tag) => tag.name.toLowerCase() === wanted)?.count ?? 0;
  });

const describeDryRun = (
  kind: TagOperation["kind"],
  from: string,
  to: string | undefined,
  count: number
) => {
  const what = {
    delete: `remove "${from}" from`,
    merge: `merge "${from}" into "${to ?? ""}" on`,
    rename: `rename "${from}" to "${to ?? ""}" on`,
  }[kind];
  return `Would ${what} ${cardsLabel(count)} in your library, and on any in Archive and Trash. Nothing changed.`;
};

export const startTagOperation = Effect.fn("startTagOperation")(function* (
  kind: TagOperation["kind"],
  from: string,
  to: string | undefined,
  options: ClientOptions & WaitFlags & { dryRun?: boolean; yes?: boolean }
) {
  const api = yield* TeakClient;
  if (options.dryRun) {
    const count = yield* tagCardCount(api, from);
    return yield* print(
      options.json
        ? {
            dryRun: true,
            from,
            kind,
            // Archive and Trash change too but aren't in this count.
            libraryCards: count,
            ...(to === undefined ? {} : { to }),
          }
        : describeDryRun(kind, from, to, count),
      options
    );
  }
  if (
    kind === "delete" &&
    !(yield* confirmed(
      Effect.map(
        tagCardCount(api, from),
        (count) =>
          `Remove "${from}" from ${cardsLabel(count)} in your library, and from any in Archive and Trash? This can't be undone.`
      ),
      "Deleting a tag changes every card that has it; add --yes to confirm",
      options
    ))
  ) {
    return yield* print(
      options.json ? { deleted: false } : "Nothing changed.",
      options
    );
  }
  let operation: TagOperation;
  if (kind === "rename") {
    operation = yield* api.tags.rename(from, to ?? "");
  } else if (kind === "merge") {
    operation = yield* api.tags.merge(from, to ?? "");
  } else {
    operation = yield* api.tags.delete(from);
  }
  if (options.wait) {
    operation = yield* waitForTagOperation(api, operation, options);
  }
  yield* reportTagOperation(operation, options);
});

export const tagOperationStatus = Effect.fn("tagOperationStatus")(function* (
  id: string,
  options: ClientOptions & WaitFlags
) {
  const api = yield* TeakClient;
  let operation = yield* api.tags.operation(id);
  if (options.wait) {
    operation = yield* waitForTagOperation(api, operation, options);
  }
  yield* reportTagOperation(operation, options);
});

export const formatHighlight = (highlight: Highlight) => {
  const quote = highlight.quote.replace(/\s+/g, " ").trim();
  const lines = [
    `${highlight.id}  ${quote}${highlight.anchored ? "" : "  (not found in the saved article yet)"}`,
  ];
  if (highlight.note) {
    lines.push(
      ...highlight.note.split("\n").map((line) => `    ${line}`.trimEnd())
    );
  }
  return lines.join("\n");
};

export const listHighlights = Effect.fn("listHighlights")(function* (
  cardId: string,
  options: GlobalOptions
) {
  const result = yield* (yield* TeakClient).highlights.list(cardId);
  if (options.json) {
    return yield* print(result, options);
  }
  yield* printList(
    result.items.map(formatHighlight),
    "No highlights on this card.",
    options
  );
});

export const addHighlight = Effect.fn("addHighlight")(function* (
  cardId: string,
  quote: string,
  options: GlobalOptions & { note?: string; prefix?: string; suffix?: string }
) {
  const highlight = yield* (yield* TeakClient).highlights.create(cardId, {
    quote,
    ...(options.note === undefined ? {} : { note: options.note }),
    ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    ...(options.suffix === undefined ? {} : { suffix: options.suffix }),
  });
  yield* print(options.json ? highlight : formatHighlight(highlight), options);
});

export const noteHighlight = Effect.fn("noteHighlight")(function* (
  id: string,
  text: string | undefined,
  options: GlobalOptions & { clear?: boolean }
) {
  if (options.clear === true && text !== undefined) {
    return yield* refuse("give the note's text or --clear, not both");
  }
  if (options.clear !== true && text === undefined) {
    return yield* refuse("give the note's text, or --clear");
  }
  const highlight = yield* (yield* TeakClient).highlights.update(id, {
    note: options.clear === true ? null : (text as string),
  });
  yield* print(options.json ? highlight : formatHighlight(highlight), options);
});

export const removeHighlights = Effect.fn("removeHighlights")(function* (
  ids: string[],
  options: GlobalOptions & { yes?: boolean }
) {
  const what =
    ids.length === 1 ? "this highlight" : `these ${ids.length} highlights`;
  if (
    !(yield* confirmed(
      `Delete ${what} and ${ids.length === 1 ? "its note" : "their notes"}? This can't be undone.`,
      "Deleting a highlight can't be undone; add --yes to confirm",
      options
    ))
  ) {
    return yield* print(
      options.json ? { deleted: [] } : "Nothing deleted.",
      options
    );
  }
  const api = yield* TeakClient;
  const { failed, succeeded } = yield* eachCard(ids, (id) =>
    api.highlights.delete(id)
  );
  yield* writeBatch(
    options.json
      ? {
          ...(failed.length > 0 ? { failed: failed.map(failureJson) } : {}),
          deleted: succeeded,
        }
      : succeeded.map((id) => `Removed highlight ${id}`).join("\n"),
    failed,
    options,
    {
      noun: "highlights",
      retry: retryWith("highlights delete"),
      total: ids.length,
    }
  );
});
