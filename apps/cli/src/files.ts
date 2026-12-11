import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  inferFileFormat,
  isGenericMimeType,
  MAX_FILE_SIZE,
  mimeTypeForFileName,
} from "@teak/shared/fileFormats";
import {
  isMarkdownFileName,
  MARKDOWN_CONTENT_MAX_BYTES,
  MARKDOWN_CONTENT_TOO_LARGE_MESSAGE,
} from "@teak/shared/markdown";
import {
  Effect,
  FileSystem,
  Option,
  Queue,
  Stdio,
  Stream,
  Terminal,
} from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { type CardType, parseTags, TeakApiError } from "teak-sdk";
import { TeakClient } from "teak-sdk/effect";
import { InvalidArgumentError } from "./errors";
import { plainOutput } from "./mode";
import {
  type ClientOptions,
  type GlobalOptions,
  print,
  stderr,
} from "./runtime";
import { parseWebUrl } from "./webUrl";

const MAX_STDIN_BYTES = 1024 * 1024;

const tooMuchStdin = () =>
  new InvalidArgumentError("stdin input must be at most 1MB");

/** Everything piped in, up to 1MB; nothing at a terminal. */
export const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio;
  if (yield* stdio.stdinIsTerminal) {
    return "";
  }
  const bytes = yield* stdio.stdin.pipe(
    Stream.runFoldEffect(
      () => new Uint8Array(0),
      (read, chunk) =>
        read.byteLength + chunk.byteLength > MAX_STDIN_BYTES
          ? Effect.fail(tooMuchStdin())
          : Effect.succeed(concatBytes(read, chunk))
    ),
    Effect.mapError((error) =>
      error instanceof InvalidArgumentError
        ? error
        : new InvalidArgumentError("couldn't read stdin")
    )
  );
  return new TextDecoder().decode(bytes);
});

const concatBytes = (a: Uint8Array, b: Uint8Array) => {
  const joined = new Uint8Array(a.byteLength + b.byteLength);
  joined.set(a);
  joined.set(b, a.byteLength);
  return joined;
};

/** Ctrl+C at a question stops the command like anywhere else. */
export const interruptSelf = Effect.sync(() => {
  process.kill(process.pid, "SIGINT");
}).pipe(Effect.andThen(Effect.never));

// Reads a line at a terminal without echoing it. Ctrl+C stops the command.
const askHidden = (question: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const terminal = yield* Terminal.Terminal;
      yield* stderr(question);
      const keys = yield* terminal.readInput;
      let value = "";
      while (true) {
        const next = yield* Queue.take(keys).pipe(Effect.option);
        if (Option.isNone(next)) {
          break;
        }
        const { input, key } = next.value;
        if (key.name === "return" || key.name === "enter") {
          break;
        }
        if (key.ctrl && key.name === "c") {
          yield* stderr("\n");
          return yield* interruptSelf;
        }
        if (key.name === "backspace") {
          value = value.slice(0, -1);
        } else if (Option.isSome(input) && input.value >= " ") {
          value += input.value;
        }
      }
      yield* stderr("\n");
      return value;
    })
  );

/**
 * `--api-key -`: the key from stdin, so it stays out of the shell's history
 * and other processes' view. At a terminal it asks without echoing.
 */
export const readApiKey = Effect.fn("readApiKey")(function* (canAsk: boolean) {
  const stdio = yield* Stdio.Stdio;
  let key: string;
  if (yield* stdio.stdinIsTerminal) {
    if (!canAsk) {
      return yield* Effect.fail(
        new InvalidArgumentError(
          "--api-key - reads the key from stdin; pipe it in: teak --api-key - <command> < key.txt"
        )
      );
    }
    key = yield* askHidden("Teak API key: ");
  } else {
    key = yield* readStdin;
  }
  const trimmed = key.trim();
  if (!trimmed) {
    return yield* Effect.fail(
      new InvalidArgumentError("--api-key - read no key from stdin")
    );
  }
  if (/\s/.test(trimmed)) {
    return yield* Effect.fail(
      new InvalidArgumentError(
        "--api-key - reads only the key from stdin, on one line"
      )
    );
  }
  return trimmed;
});

export const mimeFor = (filePath: string) =>
  mimeTypeForFileName(path.basename(filePath));

/** The file's size when a regular file is at the path, else nothing. */
export const fileSize = (candidate: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    return Option.isSome(info) && info.value.type === "File"
      ? Option.some(Number(info.value.size))
      : Option.none<number>();
  });

/** What an upload of the file sends, or nothing when no file is there. */
export const getUploadFileInfo = Effect.fn("getUploadFileInfo")(function* (
  candidate: string
) {
  const size = yield* fileSize(candidate);
  if (Option.isNone(size)) {
    return null;
  }
  const refuse = (message: string) =>
    Effect.fail(new InvalidArgumentError(message));
  if (size.value > MAX_FILE_SIZE) {
    return yield* refuse(`file must be at most ${MAX_FILE_SIZE} bytes`);
  }
  const fileName = path.basename(candidate);
  if (isMarkdownFileName(fileName) && size.value > MARKDOWN_CONTENT_MAX_BYTES) {
    return yield* refuse(MARKDOWN_CONTENT_TOO_LARGE_MESSAGE);
  }
  const inferredMimeType = mimeFor(candidate);
  const format = inferFileFormat({ fileName, mimeType: inferredMimeType });
  if (!format) {
    return yield* refuse("unsupported file type");
  }
  return {
    fileName,
    fileSize: size.value,
    format,
    mimeType: isGenericMimeType(inferredMimeType)
      ? format.mimeType
      : inferredMimeType,
  };
});

/**
 * Stdin is read only when nothing else names the card, so `teak add --url`
 * inside a `while read` loop leaves the loop's input alone. Only a file named
 * on the command line is uploaded: piped text is always text, even when it
 * happens to be a path.
 */
export const resolveAddInput = (
  input: string | undefined,
  explicitFile: string | undefined,
  explicitUrl?: string
) =>
  input || explicitFile || explicitUrl
    ? Effect.succeed({
        candidate: explicitFile || input || "",
        raw: input || "",
      })
    : Effect.map(readStdin, (raw) => ({ candidate: "", raw }));

const isBareUrl = (value: string) => /^https?:\/\/\S+$/i.test(value.trim());

export const addCard = Effect.fn("addCard")(function* (
  input: string | undefined,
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
  const api = yield* TeakClient;
  const requestOptions = { idempotencyKey: `teak-cli-${randomUUID()}` };
  const cardType = options.type as CardType | undefined;
  const tags = parseTags(options.tags);
  const { candidate, raw } = yield* resolveAddInput(
    input,
    options.file,
    options.url
  );
  const uploadFile = candidate ? yield* getUploadFileInfo(candidate) : null;
  // `--file` names a file to upload; a mistyped path must not fall back to
  // saving the other words as a text card.
  if (options.file && !uploadFile) {
    return yield* Effect.fail(
      new InvalidArgumentError(`no file at ${options.file}`)
    );
  }
  if (candidate && uploadFile) {
    if (options.sourceUrl || options.sourceTitle) {
      return yield* Effect.fail(
        new InvalidArgumentError(
          "--source-url and --source-title are for text and links, not files"
        )
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* fs.readFile(candidate);
    return yield* api.cards.createFromFile(
      {
        bytes,
        cardType,
        fileName: uploadFile.fileName,
        mimeType: uploadFile.mimeType,
        notes: options.notes,
        source: "cli",
        tags,
      },
      requestOptions
    );
  }
  const urlArgument = !options.url && isBareUrl(raw);
  const url = options.url || (urlArgument ? raw.trim() : undefined);
  const content = urlArgument ? undefined : raw || undefined;
  if (!(content || url)) {
    return yield* Effect.fail(
      new InvalidArgumentError(
        "provide text, a URL, a file path, --url, --file, or stdin"
      )
    );
  }
  return yield* api.cards.create(
    {
      cardType,
      content,
      notes: options.notes,
      source: "cli",
      sourceTitle: options.sourceTitle,
      sourceUrl: options.sourceUrl,
      tags,
      url,
    },
    requestOptions
  );
});

// Checked before any download or export starts, so a rerun doesn't spend a
// weekly export on a file it then refuses to write.
export const refuseExisting = (target: string, force?: boolean) =>
  Effect.gen(function* () {
    if (force) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    if (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false))) {
      return yield* Effect.fail(
        new InvalidArgumentError(
          `${target} already exists; pass --force to replace it`
        )
      );
    }
  });

/**
 * Where `-o` sends a file: a path, or `-` for stdout. Checked before any
 * request, so a mistake costs nothing.
 */
export const outputTarget = (
  output: string | undefined,
  options: GlobalOptions
): Effect.Effect<string | undefined, InvalidArgumentError> => {
  const refuse = (message: string) =>
    Effect.fail(new InvalidArgumentError(message));
  if (output === undefined) {
    return Effect.succeed(undefined);
  }
  if (output.toLowerCase() === "json") {
    return refuse(
      "-o takes a path to save to; for JSON output add --json (or use -o ./json for a file named json)"
    );
  }
  if (output === "-") {
    if (options.json) {
      return refuse(
        "-o - writes the file to stdout, where --json would print too; use one"
      );
    }
    if (!plainOutput()) {
      return refuse(
        "-o - would print the file in the terminal; pipe it to a command, or pass -o <PATH>"
      );
    }
  }
  return Effect.succeed(output);
};

/** `-o` checked, and when it names a file, that file isn't there yet. */
export const checkedOutput = (
  output: string | undefined,
  options: GlobalOptions & { force?: boolean }
) =>
  Effect.tap(outputTarget(output, options), (target) =>
    target && target !== "-"
      ? refuseExisting(target, options.force)
      : Effect.void
  );

// The file appears whole or not at all: it's written beside the target and
// moved into place, so a failed or stopped download leaves no half a file.
// Without --force, linking refuses a file that appeared in the meantime.
export const writeNewFile = (
  target: string,
  bytes: Uint8Array,
  force?: boolean
) =>
  Effect.gen(function* () {
    if (target === "-") {
      return yield* Effect.sync(() => {
        process.stdout.write(bytes);
      });
    }
    yield* refuseExisting(target, force);
    const fs = yield* FileSystem.FileSystem;
    const temporary = path.join(
      path.dirname(target),
      `.${path.basename(target)}.${randomUUID()}.part`
    );
    const place = Effect.gen(function* () {
      yield* fs.writeFile(temporary, bytes, { flag: "wx" });
      if (force) {
        return yield* fs.rename(temporary, target);
      }
      yield* fs.link(temporary, target).pipe(
        Effect.catch((error) =>
          // AlreadyExists: the file appeared meanwhile, and this refuses it.
          // Anything else is a file system without hard links: check, then
          // move.
          Effect.andThen(
            refuseExisting(target, false),
            error.reason._tag === "AlreadyExists"
              ? Effect.fail(error)
              : fs.rename(temporary, target)
          )
        )
      );
    });
    yield* place.pipe(
      Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore))
    );
  });

/** Says where the file went: stdout carries the file itself after -o -. */
export const writeSaved = (target: string, options: GlobalOptions) =>
  target === "-"
    ? Effect.void
    : print(options.json ? { path: target } : `Saved ${target}`, options);

const downloadFailed = (message: string, status?: number) =>
  new TeakApiError("REQUEST_FAILED", message, status ? { status } : undefined);

/** The bytes at a download link Teak gave. */
export const fetchBytes = (url: string) =>
  Effect.gen(function* () {
    const target = parseWebUrl(url);
    if (!target) {
      return yield* Effect.fail(
        downloadFailed("Teak returned a download link that isn't a web address")
      );
    }
    const http = yield* HttpClient.HttpClient;
    // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
    const response = yield* http
      .get(target)
      .pipe(Effect.mapError(() => new TeakApiError("NETWORK_ERROR")));
    if (response.status < 200 || response.status >= 300) {
      return yield* Effect.fail(
        downloadFailed(
          `Download failed with status ${response.status}`,
          response.status
        )
      );
    }
    const body = yield* response.arrayBuffer.pipe(
      Effect.mapError(() => new TeakApiError("NETWORK_ERROR"))
    );
    return new Uint8Array(body);
  }).pipe(Effect.provide(FetchHttpClient.layer));
