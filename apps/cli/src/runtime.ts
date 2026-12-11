import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { homedir, platform } from "node:os";
import path from "node:path";
import { traceExport } from "@teak/api/tracing";
import { isLocalDevelopmentHostname } from "@teak/shared/localHosts";
import { Data, Duration, Effect, FileSystem, Layer, Result } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  createOAuthSession,
  createTeakClient,
  type OAuthCredentialStore,
  type OAuthCredentials,
  type OAuthSessionOptions,
  TeakApiError,
  type TeakClient,
  type TokenProvider,
} from "teak-sdk";
import {
  makeOAuthSession,
  OAuthForeignFailure,
  TeakClient as TeakService,
} from "teak-sdk/effect";
import { credentialLockPath, withCredentialLock } from "./credentialLock";
import {
  describeError,
  type ErrorContext,
  formatErrorText,
  InvalidArgumentError,
  isUsage,
} from "./errors";
import { isInteractive, marksStderr } from "./mode";
import { terminalText } from "./terminal";

const readPackageVersion = () => {
  try {
    const manifest = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8")
    ) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
};

export const VERSION = readPackageVersion();
export const EXIT = { api: 1, auth: 3, notFound: 4, rateLimited: 5, usage: 2 };

const DEFAULT_API_URL = "https://teakvault.com/api";
const SERVICE = "com.teakvault.cli";
const ACCOUNT = "default";

interface StoredCredentials {
  accessToken: string;
  binding: {
    apiUrl: string;
    issuer: string;
    clientId: string;
    ownerId?: string;
  };
  expiresAt: number;
  refreshToken: string;
}

export interface GlobalOptions {
  apiKey?: string;
  apiUrl?: string;
  fields?: string[];
  json?: boolean;
  /** Send this command's trace to Teak and print its id (`--trace`). */
  trace?: boolean;
}

export interface ClientOptions extends GlobalOptions {
  authUrl?: string;
}

export const readJson = <T>(value: string): T | null => {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
};

export const configDir = () =>
  path.join(
    process.env.XDG_CONFIG_HOME || path.join(homedir(), ".config"),
    "teak"
  );
const credentialAccount = (options: ClientOptions) =>
  apiBaseUrl(options) === DEFAULT_API_URL
    ? ACCOUNT
    : createHash("sha256").update(apiBaseUrl(options)).digest("hex");
const credentialsPath = (options: ClientOptions) =>
  path.join(
    configDir(),
    credentialAccount(options) === ACCOUNT
      ? "credentials.json"
      : `credentials-${credentialAccount(options)}.json`
  );
const ensureConfigDir = () => {
  mkdirSync(configDir(), { mode: 0o700, recursive: true });
  chmodSync(configDir(), 0o700);
};

const parseCredentials = (text: string): StoredCredentials | null => {
  if (text.length > 64 * 1024) {
    return null;
  }
  const raw = readJson<Record<string, unknown>>(text);
  if (
    !raw ||
    Array.isArray(raw) ||
    typeof raw.accessToken !== "string" ||
    !raw.accessToken ||
    (raw.refreshToken !== undefined && typeof raw.refreshToken !== "string") ||
    (raw.expiresAt !== undefined &&
      (typeof raw.expiresAt !== "number" ||
        !Number.isSafeInteger(raw.expiresAt) ||
        raw.expiresAt < 0))
  ) {
    return null;
  }
  const value = raw.binding as Record<string, unknown> | undefined;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.apiUrl !== "string" ||
    typeof value.issuer !== "string" ||
    typeof value.clientId !== "string" ||
    (value.ownerId !== undefined &&
      (typeof value.ownerId !== "string" || !value.ownerId))
  ) {
    return null;
  }
  const savedBinding: StoredCredentials["binding"] = {
    apiUrl: value.apiUrl,
    issuer: value.issuer,
    clientId: value.clientId,
    ...(typeof value.ownerId === "string" ? { ownerId: value.ownerId } : {}),
  };
  return {
    accessToken: raw.accessToken,
    refreshToken: typeof raw.refreshToken === "string" ? raw.refreshToken : "",
    expiresAt: typeof raw.expiresAt === "number" ? raw.expiresAt : 0,
    binding: savedBinding,
  };
};
export const credentialSourceOrder = (
  fileText: string
): ("file" | "keychain")[] =>
  readJson<Record<string, unknown>>(fileText)?.fallbackAuthority === true
    ? ["file"]
    : ["keychain", "file"];
const readKeychain = (options: ClientOptions) => {
  if (platform() !== "darwin") {
    return "";
  }
  const found = spawnSync(
    "security",
    [
      "find-generic-password",
      "-a",
      credentialAccount(options),
      "-s",
      SERVICE,
      "-w",
    ],
    { encoding: "utf8" }
  );
  return found.status === 0 ? found.stdout.trim() : "";
};
export const readCredentials = (
  options: ClientOptions = {}
): StoredCredentials | null => {
  const file = credentialsPath(options);
  const fileText = existsSync(file) ? readFileSync(file, "utf8") : "";
  for (const source of credentialSourceOrder(fileText)) {
    const text = source === "file" ? fileText : readKeychain(options);
    if (text) {
      return parseCredentials(text);
    }
  }
  return null;
};

const writeCredentials = (
  credentials: StoredCredentials,
  options: ClientOptions
) => {
  const payload = JSON.stringify(credentials);
  const destination = credentialsPath(options);
  const authoritativeFallback =
    existsSync(destination) &&
    readJson<Record<string, unknown>>(readFileSync(destination, "utf8"))
      ?.fallbackAuthority === true;
  if (platform() === "darwin") {
    // The command goes over stdin as hex so the tokens never appear in the
    // process list. The account is a fixed name or a hash; neither needs quoting.
    const saved = spawnSync("security", ["-i"], {
      encoding: "utf8",
      input: `add-generic-password -U -a ${credentialAccount(options)} -s ${SERVICE} -X ${Buffer.from(payload, "utf8").toString("hex")}\n`,
    });
    if (saved.status === 0 && !authoritativeFallback) {
      return;
    }
  }
  ensureConfigDir();
  const temporary = `${destination}.${randomBytes(16).toString("hex")}.tmp`;
  writeFileSync(
    temporary,
    JSON.stringify({ ...credentials, fallbackAuthority: true }),
    { mode: 0o600, flag: "wx" }
  );
  renameSync(temporary, destination);
};

export const clearCredentials = (options: ClientOptions = {}) => {
  if (platform() === "darwin") {
    spawnSync(
      "security",
      [
        "delete-generic-password",
        "-a",
        credentialAccount(options),
        "-s",
        SERVICE,
      ],
      {
        encoding: "utf8",
      }
    );
  }
  if (existsSync(credentialsPath(options))) {
    writeFileSync(credentialsPath(options), "", { mode: 0o600 });
  }
};

const withoutTrailingSlashes = (value: string) => {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
};

export const apiBaseUrl = (options: ClientOptions) =>
  withoutTrailingSlashes(
    options.apiUrl || process.env.TEAK_API_URL || DEFAULT_API_URL
  );
const explicitAuthUrl = (options: ClientOptions) => {
  const explicitAuth = options.authUrl || process.env.TEAK_AUTH_URL;
  return explicitAuth
    ? new URL(withoutTrailingSlashes(explicitAuth))
    : undefined;
};
const fromStored = (
  stored: StoredCredentials | null
): OAuthCredentials | null =>
  stored && {
    accessToken: stored.accessToken,
    expiresAt: stored.expiresAt,
    refreshToken: stored.refreshToken,
    origin: stored.binding.apiUrl,
    issuer: stored.binding.issuer,
    clientId: stored.binding.clientId,
    ...(stored.binding.ownerId ? { ownerId: stored.binding.ownerId } : {}),
  };
const toStored = (credentials: OAuthCredentials): StoredCredentials => ({
  accessToken: credentials.accessToken,
  expiresAt: credentials.expiresAt,
  refreshToken: credentials.refreshToken,
  binding: {
    apiUrl: credentials.origin ?? "",
    issuer: credentials.issuer ?? "",
    clientId: credentials.clientId ?? "",
    ...(credentials.ownerId ? { ownerId: credentials.ownerId } : {}),
  },
});
const credentialStore = (options: ClientOptions): OAuthCredentialStore => ({
  read: () => fromStored(readCredentials(options)),
  write: (credentials) =>
    credentials
      ? writeCredentials(toStored(credentials), options)
      : clearCredentials(options),
});
const credentialOperation = <T>(
  options: ClientOptions,
  work: () => Promise<T>
) => {
  ensureConfigDir();
  return withCredentialLock(
    credentialLockPath(configDir(), credentialAccount(options)),
    work
  );
};
/** The CLI's sign-in: kept in the keychain or a file, one process at a time. */
const sessionOptions = (options: ClientOptions): OAuthSessionOptions => {
  const authUrl = explicitAuthUrl(options);
  const localIssuer =
    authUrl &&
    (isLocalDevelopmentHostname(authUrl.hostname) ||
      authUrl.hostname === "[::1]")
      ? authUrl.href
      : undefined;
  return {
    apiUrl: apiBaseUrl(options),
    surface: "cli",
    store: credentialStore(options),
    lock: (work) => credentialOperation(options, work),
    ...(authUrl ? { expectedIssuer: authUrl.href } : {}),
    ...(localIssuer ? { localIssuer } : {}),
  };
};
/** A sign-in failure as the CLI reports it: a transport's own error, as sent. */
const signInError = (error: unknown) =>
  error instanceof OAuthForeignFailure ? error.cause : error;
const logoutMarker = (options: ClientOptions) =>
  path.join(configDir(), `logout-${credentialAccount(options)}`);
// Read inside the session's save check, a plain callback.
const readLogoutMarker = (options: ClientOptions) =>
  existsSync(logoutMarker(options))
    ? readFileSync(logoutMarker(options), "utf8")
    : "";

export class SignOutFailed extends Data.TaggedError("SignOutFailed")<{
  readonly cause: unknown;
}> {
  override readonly message =
    "Could not disconnect Teak CLI. Your credentials are still saved. Check your connection and run teak logout again.";
}

export const logout = Effect.fn("logout")(function* (
  options: ClientOptions = {}
) {
  const fs = yield* FileSystem.FileSystem;
  yield* Effect.sync(ensureConfigDir);
  // A sign-in finishing in another process sees this and drops its grant.
  yield* fs.writeFileString(
    logoutMarker(options),
    randomBytes(16).toString("hex"),
    { mode: 0o600 }
  );
  const result = yield* makeOAuthSession(sessionOptions(options)).signOut.pipe(
    Effect.mapError((cause) => new SignOutFailed({ cause }))
  );
  return result === "signed-out-here"
    ? "Signed out on this device. To disconnect other installations, use Settings → Security → Connected apps."
    : "Logged out of Teak.";
});
const tokenProvider = (options: ClientOptions): TokenProvider => {
  const explicit = options.apiKey || process.env.TEAK_API_KEY;
  return explicit
    ? { getAccessToken: () => explicit }
    : createOAuthSession(sessionOptions(options)).tokenProvider();
};

const clientOptions = (options: ClientOptions) => ({
  baseUrl: apiBaseUrl(options),
  timeoutMs: Number(process.env.TEAK_API_REQUEST_TIMEOUT_MS) || 10_000,
  tokenProvider: tokenProvider(options),
  userAgent: `teak-cli/${VERSION}`,
});

export const client = (options: ClientOptions): TeakClient =>
  createTeakClient(clientOptions(options));

/**
 * Where a command's spans go: `TEAK_OTLP_URL`, or with `--trace` the
 * API's own OTLP proxy. Neither set, nothing is exported.
 */
export const traceUrl = (options: ClientOptions): string | undefined =>
  process.env.TEAK_OTLP_URL ||
  (options.trace ? `${apiBaseUrl(options)}/otlp/v1/traces` : undefined);

/**
 * Runs a command in a `teak <command>` span and, when tracing is on,
 * exports every span of it (the SDK's `/v1` calls carry the trace on to
 * the Core Worker) before the command ends. `--trace` prints the trace id
 * on stderr. Only exportable attributes leave the device
 * (`isExportableAttribute` in `@teak/api/tracing`).
 */
export const traced =
  (command: string, options: ClientOptions) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => {
    const url = traceUrl(options);
    if (!url) {
      return effect;
    }
    return Effect.gen(function* () {
      const span = yield* Effect.orDie(Effect.currentSpan);
      return yield* effect.pipe(
        Effect.ensuring(
          options.trace ? stderr(`Trace: ${span.traceId}\n`) : Effect.void
        )
      );
    }).pipe(
      Effect.withSpan(`teak ${command}`, {
        attributes: { "teak.command": command },
      }),
      Effect.provide(
        traceExport({
          sampleRate: 1,
          serviceName: "teak-cli",
          serviceVersion: VERSION,
          url,
        }).pipe(Layer.provide(FetchHttpClient.layer))
      )
    );
  };

/**
 * The SDK's Effect client for a command's options. Built when a command
 * first asks for `TeakClient`, so commands that send nothing build nothing.
 */
export const teakClientLayer = (options: ClientOptions) =>
  Layer.suspend(() => TeakService.layer(clientOptions(options)));

const pickFields = (value: unknown, fields: string[]) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    fields
      .filter((field) => field in record)
      .map((field) => [field, record[field]])
  );
};

/**
 * `--fields id,url` keeps those keys: of each item in a listing (its paging
 * stays), of each element of an array, or of a single result.
 */
export const selectFields = (value: unknown, fields?: string[]): unknown => {
  if (!fields?.length) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => pickFields(item, fields));
  }
  const record = value as Record<string, unknown> | null;
  if (record && typeof record === "object" && Array.isArray(record.items)) {
    return {
      ...record,
      items: record.items.map((item) => pickFields(item, fields)),
    };
  }
  return pickFields(value, fields);
};

// The records `--fields` picks keys from: a listing's items, an array's
// elements, or one result.
const fieldRecords = (value: unknown): Record<string, unknown>[] => {
  const records = (list: unknown[]) =>
    list.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item)
    );
  if (Array.isArray(value)) {
    return records(value);
  }
  const record = value as Record<string, unknown> | null;
  if (record && typeof record === "object" && Array.isArray(record.items)) {
    return records(record.items);
  }
  return record && typeof record === "object" ? [record] : [];
};

/** The `--fields` names no record in the result has, and the ones it does. */
export const unknownFields = (value: unknown, fields: string[]) => {
  const records = fieldRecords(value);
  if (records.length === 0) {
    return { known: [], unknown: [] };
  }
  const known = [...new Set(records.flatMap((item) => Object.keys(item)))];
  return {
    known: known.sort(),
    unknown: fields.filter((field) => !known.includes(field)),
  };
};

// Set once the command is known: a read can refuse an unknown --fields name
// before it prints, while a change has already happened by then.
let commandChangesData = false;
export const setCommandChangesData = (changes: boolean) => {
  commandChangesData = changes;
};

const checkFields = (value: unknown, fields: string[]) => {
  const { known, unknown } = unknownFields(value, fields);
  if (unknown.length === 0) {
    return;
  }
  const names = unknown.map((field) => `"${field}"`).join(", ");
  const message = `unknown field${unknown.length === 1 ? "" : "s"} ${names}; fields here: ${known.join(", ")}`;
  if (!commandChangesData) {
    throw new InvalidArgumentError(message);
  }
  // The change went through, so the result still prints; the warning is one
  // JSON line like every other message in --json mode.
  process.stderr.write(
    `${JSON.stringify({ warning: { fields: known, message: `${message}. The change was made.`, reason: "unknown_fields", unknownFields: unknown } })}\n`
  );
};

export const write = (value: unknown, options: GlobalOptions) => {
  if (options.json) {
    if (options.fields?.length) {
      checkFields(value, options.fields);
    }
    process.stdout.write(
      `${JSON.stringify(selectFields(value, options.fields), null, 2)}\n`
    );
    return;
  }
  process.stdout.write(`${terminalText(String(value))}\n`);
};

/** Status for a person, never the answer: it goes to stderr. */
export const writeStatus = (text: string, options: GlobalOptions) => {
  if (!options.json) {
    process.stderr.write(`${terminalText(text)}\n`);
  }
};

/**
 * A warning on stderr: something worked but needs attention. Marked with !
 * for a person, "Warning:" in a log, and left out of --json output.
 */
export const warn = (text: string, options: { json?: boolean }) => {
  if (!options.json) {
    process.stderr.write(
      `${marksStderr() ? "! " : "Warning: "}${terminalText(text)}\n`
    );
  }
};

/**
 * A next step after a success, for a person at a terminal only: never in JSON,
 * a pipe, CI or an agent's shell.
 */
export const writeTip = (text: string, options: GlobalOptions) => {
  if (!options.json && isInteractive()) {
    process.stderr.write(`${text}\n`);
  }
};

// A human listing with nothing in it says so on stderr and leaves stdout
// empty, so a pipe gets no stray blank line and a person gets an answer.
export const writeList = (
  lines: string[],
  emptyMessage: string,
  options: GlobalOptions
) => {
  if (lines.length === 0) {
    process.stderr.write(`${emptyMessage}\n`);
    return;
  }
  write(lines.join("\n"), options);
};

/**
 * One error on stderr: with --json a single JSON line, otherwise the
 * headline, the request id and what to do next.
 */
export const writeError = (
  error: unknown,
  options: GlobalOptions,
  context: Omit<ErrorContext, "apiUrl"> = {}
) => {
  const report = describeError(error, {
    ...context,
    apiUrl: apiBaseUrl(options),
  });
  process.stderr.write(
    `${options.json ? JSON.stringify({ error: report }) : `${marksStderr() ? "✗ " : ""}${terminalText(formatErrorText(report))}`}\n`
  );
};

// The writers above as Effects, for command handlers.
const effectful =
  <A extends unknown[]>(writer: (...args: A) => void) =>
  (...args: A): Effect.Effect<void, InvalidArgumentError> =>
    Effect.try({
      try: () => writer(...args),
      catch: (error) => error as InvalidArgumentError,
    });

/** `write` as an Effect: fails when a read's --fields names nothing. */
export const print = effectful(write);
export const printList = effectful(writeList);
export const printStatus = effectful(writeStatus);
export const printTip = effectful(writeTip);
export const printWarning = effectful(warn);

/** Text on stderr as it is. */
export const stderr = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(text);
  });

/** The exit code the command ends with unless it fails. */
export const setExitCode = (code: number) =>
  Effect.sync(() => {
    process.exitCode = code;
  });

// What is still true if the command is stopped now: a wait leaves its job
// running on Teak, and says how to check on it.
let interruptNote: string | undefined;
let progressShown = false;

/** Runs a wait; Ctrl+C during it says the job keeps going and how to check. */
export const whileWaiting = async <T>(
  note: string,
  work: () => Promise<T>
): Promise<T> => {
  interruptNote = note;
  try {
    return await work();
  } finally {
    interruptNote = undefined;
  }
};

/** `whileWaiting` for an Effect: the note holds while it runs. */
export const waiting = <A, E, R>(
  note: string,
  work: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      interruptNote = note;
    }),
    () => work,
    () =>
      Effect.sync(() => {
        interruptNote = undefined;
      })
  );

/** A progress line is on stderr and must be cleared before anything else prints. */
export const setProgressShown = (shown: boolean) => {
  progressShown = shown;
};

/**
 * What to say when the command is stopped: a wait's note, or for a change
 * that may already have reached Teak, that its outcome isn't known.
 */
export const interruptedNext = () => {
  if (interruptNote) {
    return interruptNote;
  }
  return commandChangesData
    ? "A change already sent may still finish; check before running the command again."
    : undefined;
};

export const clearProgress = () => {
  if (progressShown) {
    process.stderr.write("\r\x1b[K");
    progressShown = false;
  }
};

export const exitCodeFor = (error: unknown) => {
  if (isUsage(error)) {
    return EXIT.usage;
  }
  switch (error instanceof TeakApiError ? error.kind : undefined) {
    case "auth":
      return EXIT.auth;
    case "not_found":
      return EXIT.notFound;
    case "rate_limited":
      return EXIT.rateLimited;
    default:
      return EXIT.api;
  }
};

// Not `cmd /c start` on Windows: cmd reads the `&` between query parameters
// as a command separator, which drops the rest of the link and runs what
// follows it.
export const browserCommand = (
  os: NodeJS.Platform,
  url: string
): [string, string[]] => {
  if (os === "darwin") {
    return ["open", [url]];
  }
  if (os === "win32") {
    return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  }
  return ["xdg-open", [url]];
};

/** Opens the link in a browser; succeeds with whether one could start. */
export const browse = (url: string): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const [command, args] = browserCommand(platform(), url);
    try {
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.once("error", () => resume(Effect.succeed(false)));
      child.once("spawn", () => {
        child.unref();
        resume(Effect.succeed(true));
      });
    } catch {
      resume(Effect.succeed(false));
    }
  });

export const openBrowser = (url: string): Promise<boolean> =>
  Effect.runPromise(browse(url));

const SIGN_IN_PORTS = [14_210, 24_210];
const SIGN_IN_TIMEOUT = Duration.minutes(5);

const sameText = (received: string, expected: string) => {
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Ends the browser's wait with a page that says how sign-in went. */
type Respond = (ok: boolean) => void;

export class SignInTimedOut extends Data.TaggedError("SignInTimedOut")<
  Record<never, never>
> {
  override readonly message = "Timed out waiting for browser sign-in.";
}

/**
 * Waits on a loopback port for the browser's redirect back from sign-in.
 * Redirects for another sign-in are answered 400 and ignored; the one that
 * matches is held open, and `answered.respond` says how the sign-in ended.
 */
const awaitRedirect = (
  server: Server,
  port: number,
  url: URL,
  redirectUri: string,
  options: { browser?: boolean },
  answered: { respond?: Respond }
) =>
  Effect.callback<string, NodeJS.ErrnoException>((resume) => {
    const state = url.searchParams.get("state") ?? "";
    const onRequest = (request: IncomingMessage, response: ServerResponse) => {
      const callback = new URL(request.url || "/", redirectUri);
      if (
        callback.pathname !== "/oauth/callback" ||
        !sameText(callback.searchParams.get("state") || "", state)
      ) {
        response.writeHead(400).end("Invalid Teak sign-in callback.");
        return;
      }
      if (answered.respond) {
        response.writeHead(409).end("Sign-in is already completing.");
        return;
      }
      answered.respond = (ok) => {
        response
          .writeHead(ok ? 200 : 400, { "Content-Type": "text/html" })
          .end(
            ok
              ? "<p>Return to your terminal to finish signing in.</p>"
              : "<p>Teak sign-in could not complete. Run teak login again.</p>"
          );
      };
      resume(Effect.succeed(callback.href));
    };
    const onError = (error: NodeJS.ErrnoException) =>
      resume(Effect.fail(error));
    server.on("request", onRequest);
    server.on("error", onError);
    server.listen(port, "127.0.0.1", () => {
      process.stderr.write(`${url.toString()}\n`);
      if (options.browser === false || !isInteractive()) {
        process.stderr.write("Open the link above to sign in.\n");
        return;
      }
      Effect.runFork(
        browse(url.toString()).pipe(
          Effect.tap((opened) =>
            opened
              ? Effect.void
              : stderr(
                  "Couldn't open a browser. Open the link above to sign in.\n"
                )
          )
        )
      );
    });
    return Effect.sync(() => {
      server.off("request", onRequest);
      server.off("error", onError);
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: SIGN_IN_TIMEOUT,
      orElse: () => Effect.fail(new SignInTimedOut()),
    })
  );

/** One sign-in attempt on `port`, with its own loopback server. */
const signInOn = (
  port: number,
  options: ClientOptions & { browser?: boolean },
  logoutEpochAtStart: string
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => createServer()),
        (opened) => Effect.sync(() => opened.close(() => undefined))
      );
      const answered: { respond?: Respond } = {};
      const context = yield* Effect.context<never>();
      const result = yield* makeOAuthSession(sessionOptions(options))
        .signIn({
          // The session's browser hand-off is a Promise callback.
          authorize: (url) =>
            Effect.runPromiseWith(context)(
              awaitRedirect(server, port, url, redirectUri, options, answered)
            ),
          cancelled: () => readLogoutMarker(options) !== logoutEpochAtStart,
          redirectUri,
        })
        .pipe(Effect.mapError(signInError), Effect.result);
      answered.respond?.(Result.isSuccess(result));
      return result;
    })
  );

export class NoCallbackPort extends Data.TaggedError("NoCallbackPort")<
  Record<never, never>
> {
  override readonly message = "Could not bind a local OAuth callback port.";
}

const portTaken = (error: unknown) =>
  (error as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";

export const login = Effect.fn("login")(function* (
  options: ClientOptions & { browser?: boolean }
) {
  const logoutEpochAtStart = readLogoutMarker(options);
  for (const port of SIGN_IN_PORTS) {
    const result = yield* signInOn(port, options, logoutEpochAtStart);
    if (Result.isSuccess(result)) {
      return "Logged in to Teak.";
    }
    if (!portTaken(result.failure)) {
      return yield* Effect.fail(result.failure);
    }
  }
  return yield* new NoCallbackPort();
});
