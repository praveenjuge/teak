import { spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { platform } from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { traceExport } from "@teak/api/tracing";
import { isLocalDevelopmentHostname } from "@teak/shared/web/localHosts";
import {
  Data,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Result,
  Stream,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { type OAuthCredentials, TeakApiError } from "teak-sdk";
import {
  makeOAuthSession,
  type OAuthCredentialEffectStore,
  OAuthForeignFailure,
  type OAuthSessionEffectOptions,
  TeakClient,
  type TokenEffectProvider,
} from "teak-sdk/effect";
import { configDir } from "./configDir";
import { credentialLock, credentialLockPath } from "./credentialLock";
import {
  describeError,
  type ErrorContext,
  formatErrorText,
  InvalidArgumentError,
  isUsage,
} from "./errors";
import { text as message } from "./i18n";
import { isInteractive, marksStderr } from "./mode";
import { terminalText } from "./terminal";

const readPackageVersion = () =>
  Result.getOrElse(
    Result.try(() => {
      const manifest = JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8")
      ) as { version?: unknown };
      return typeof manifest.version === "string" ? manifest.version : "0.0.0";
    }),
    () => "0.0.0"
  );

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
  trace?: boolean;
}

export interface ClientOptions extends GlobalOptions {
  authUrl?: string;
}

export const readJson = <T>(value: string): T | null =>
  Result.getOrNull(Result.try(() => JSON.parse(value) as T));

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
const ensureConfigDir = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(configDir(), { mode: 0o700, recursive: true });
  yield* fs.chmod(configDir(), 0o700);
});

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
/** Runs macOS's `security`: whether it worked, and what it printed. */
const security = (args: string[], input?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make("security", args, {
          stderr: "ignore",
          stdin:
            input === undefined
              ? "ignore"
              : Stream.make(new TextEncoder().encode(input)),
        })
      );
      const [output, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
        { concurrency: 2 }
      );
      return { ok: code === 0, output };
    })
  ).pipe(Effect.orElseSucceed(() => ({ ok: false, output: "" })));

const readKeychain = (options: ClientOptions) =>
  platform() === "darwin"
    ? security([
        "find-generic-password",
        "-a",
        credentialAccount(options),
        "-s",
        SERVICE,
        "-w",
      ]).pipe(Effect.map(({ ok, output }) => (ok ? output.trim() : "")))
    : Effect.succeed("");

/** A file's text, or "" when it isn't there. */
const textAt = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
});

export const readCredentials = Effect.fnUntraced(function* (
  options: ClientOptions = {}
) {
  const fileText = yield* textAt(credentialsPath(options));
  for (const source of credentialSourceOrder(fileText)) {
    const text = source === "file" ? fileText : yield* readKeychain(options);
    if (text) {
      return parseCredentials(text);
    }
  }
  return null;
});

const writeCredentials = Effect.fnUntraced(function* (
  credentials: StoredCredentials,
  options: ClientOptions
) {
  const fs = yield* FileSystem.FileSystem;
  const payload = JSON.stringify(credentials);
  const destination = credentialsPath(options);
  const authoritativeFallback =
    readJson<Record<string, unknown>>(yield* textAt(destination))
      ?.fallbackAuthority === true;
  if (platform() === "darwin") {
    // The command goes over stdin as hex so the tokens never appear in the
    // process list. The account is a fixed name or a hash; neither needs quoting.
    const saved = yield* security(
      ["-i"],
      `add-generic-password -U -a ${credentialAccount(options)} -s ${SERVICE} -X ${Buffer.from(payload, "utf8").toString("hex")}\n`
    );
    if (saved.ok && !authoritativeFallback) {
      return;
    }
  }
  yield* ensureConfigDir;
  const temporary = `${destination}.${randomBytes(16).toString("hex")}.tmp`;
  yield* fs.writeFileString(
    temporary,
    JSON.stringify({ ...credentials, fallbackAuthority: true }),
    { mode: 0o600, flag: "wx" }
  );
  yield* fs.rename(temporary, destination);
});

const clearCredentials = Effect.fnUntraced(function* (options: ClientOptions) {
  const fs = yield* FileSystem.FileSystem;
  if (platform() === "darwin") {
    yield* security([
      "delete-generic-password",
      "-a",
      credentialAccount(options),
      "-s",
      SERVICE,
    ]);
  }
  if (yield* fs.exists(credentialsPath(options))) {
    yield* fs.writeFileString(credentialsPath(options), "", { mode: 0o600 });
  }
});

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
const onThisMachine = Effect.provide(NodeServices.layer);

const credentialStore = (
  options: ClientOptions
): OAuthCredentialEffectStore => ({
  read: () =>
    readCredentials(options).pipe(Effect.map(fromStored), onThisMachine),
  write: (credentials) =>
    (credentials
      ? writeCredentials(toStored(credentials), options)
      : clearCredentials(options)
    ).pipe(onThisMachine),
});
const sessionOptions = (options: ClientOptions): OAuthSessionEffectOptions => {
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
    withLock: (work) =>
      ensureConfigDir.pipe(
        Effect.andThen(
          credentialLock(
            credentialLockPath(configDir(), credentialAccount(options)),
            work
          )
        ),
        onThisMachine
      ),
    ...(authUrl ? { expectedIssuer: authUrl.href } : {}),
    ...(localIssuer ? { localIssuer } : {}),
  };
};
const signInError = (error: unknown) =>
  error instanceof OAuthForeignFailure ? error.cause : error;
const logoutMarker = (options: ClientOptions) =>
  path.join(configDir(), `logout-${credentialAccount(options)}`);
const readLogoutMarker = (options: ClientOptions) =>
  textAt(logoutMarker(options));

export class SignOutFailed extends Data.TaggedError("SignOutFailed")<{
  readonly cause: unknown;
}> {
  override readonly message = message("auth.signOutFailed");
}

export const logout = Effect.fn("logout")(function* (
  options: ClientOptions = {}
) {
  const fs = yield* FileSystem.FileSystem;
  yield* ensureConfigDir;
  yield* fs.writeFileString(
    logoutMarker(options),
    randomBytes(16).toString("hex"),
    { mode: 0o600 }
  );
  const result = yield* makeOAuthSession(sessionOptions(options)).signOut.pipe(
    Effect.mapError((cause) => new SignOutFailed({ cause }))
  );
  return result === "signed-out-here"
    ? message("auth.signedOutHere")
    : message("auth.loggedOut");
});
const tokenProvider = (options: ClientOptions): TokenEffectProvider => {
  const explicit = options.apiKey || process.env.TEAK_API_KEY;
  if (explicit) {
    return { getAccessToken: () => explicit };
  }
  const session = makeOAuthSession(sessionOptions(options));
  const token = (rejectedToken?: string) =>
    session
      .accessToken(rejectedToken === undefined ? {} : { rejectedToken })
      .pipe(Effect.mapError(signInError));
  return { getAccessToken: () => token(), onUnauthorized: token };
};

const clientOptions = (options: ClientOptions) => ({
  baseUrl: apiBaseUrl(options),
  timeoutMs: Number(process.env.TEAK_API_REQUEST_TIMEOUT_MS) || 10_000,
  tokenProvider: tokenProvider(options),
  userAgent: `teak-cli/${VERSION}`,
});

/**
 * Where a command's spans go: `TEAK_OTLP_URL`, or with `--trace` the
 * API's own OTLP proxy. Neither set, nothing is exported.
 */
export const traceUrl = (options: ClientOptions): string | undefined =>
  process.env.TEAK_OTLP_URL ||
  (options.trace ? `${apiBaseUrl(options)}/otlp/v1/traces` : undefined);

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

export const teakClientLayer = (options: ClientOptions) =>
  Layer.suspend(() => TeakClient.layer(clientOptions(options)));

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

let commandChangesData = false;
export const setCommandChangesData = (changes: boolean) => {
  commandChangesData = changes;
};

export const stdout = (text: string) =>
  Effect.sync(() => {
    process.stdout.write(text);
  });

export const stderr = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(text);
  });

const checkFields = (
  value: unknown,
  fields: string[]
): Effect.Effect<void, InvalidArgumentError> =>
  Effect.suspend(() => {
    const { known, unknown } = unknownFields(value, fields);
    if (unknown.length === 0) {
      return Effect.void;
    }
    const names = unknown.map((field) => `"${field}"`).join(", ");
    const problem = message("fields.unknown", {
      count: unknown.length,
      names,
      known: known.join(", "),
    });
    return commandChangesData
      ? stderr(
          `${JSON.stringify({ warning: { fields: known, message: `${problem}. ${message("fields.changeMade")}`, reason: "unknown_fields", unknownFields: unknown } })}\n`
        )
      : Effect.fail(new InvalidArgumentError(problem));
  });

/** An answer as JSON on stdout, whatever the command's options. */
export const printJson = (value: unknown) =>
  stdout(`${JSON.stringify(value, null, 2)}\n`);

/** A command's answer, on stdout: JSON with `--json`, else text. */
export const print = (
  value: unknown,
  options: GlobalOptions
): Effect.Effect<void, InvalidArgumentError> => {
  if (!options.json) {
    return stdout(`${terminalText(String(value))}\n`);
  }
  const { fields } = options;
  const answer = printJson(selectFields(value, fields));
  return fields?.length
    ? checkFields(value, fields).pipe(Effect.andThen(answer))
    : answer;
};

/** Status for a person, never the answer: it goes to stderr. */
export const printStatus = (text: string, options: GlobalOptions) =>
  options.json ? Effect.void : stderr(`${terminalText(text)}\n`);

export const printWarning = (text: string, options: { json?: boolean }) =>
  options.json
    ? Effect.void
    : stderr(
        `${marksStderr() ? "! " : `${message("common.warning")} `}${terminalText(text)}\n`
      );

/**
 * A next step after a success, for a person at a terminal only: never in JSON,
 * a pipe, CI or an agent's shell.
 */
export const printTip = (text: string, options: GlobalOptions) =>
  !options.json && isInteractive() ? stderr(`${text}\n`) : Effect.void;

// A human listing with nothing in it says so on stderr and leaves stdout
// empty, so a pipe gets no stray blank line and a person gets an answer.
export const printList = (
  lines: string[],
  emptyMessage: string,
  options: GlobalOptions
) =>
  lines.length === 0
    ? stderr(`${emptyMessage}\n`)
    : print(lines.join("\n"), options);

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

export const setExitCode = (code: number) =>
  Effect.sync(() => {
    process.exitCode = code;
  });

let interruptNote: string | undefined;
let progressShown = false;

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

export const interruptedNext = () => {
  if (interruptNote) {
    return interruptNote;
  }
  return commandChangesData
    ? message("interrupted.changeMayFinish")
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
    const spawned = Result.try(() =>
      spawn(command, args, { detached: true, stdio: "ignore" })
    );
    if (Result.isFailure(spawned)) {
      resume(Effect.succeed(false));
      return;
    }
    const child = spawned.success;
    child.once("error", () => resume(Effect.succeed(false)));
    child.once("spawn", () => {
      child.unref();
      resume(Effect.succeed(true));
    });
  });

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
  override readonly message = message("auth.browserTimedOut");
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
        response.writeHead(400).end(message("auth.callback.invalid"));
        return;
      }
      if (answered.respond) {
        response.writeHead(409).end(message("auth.callback.completing"));
        return;
      }
      answered.respond = (ok) => {
        response
          .writeHead(ok ? 200 : 400, { "Content-Type": "text/html" })
          .end(
            ok
              ? `<p>${message("auth.callback.returnToTerminal")}</p>`
              : `<p>${message("auth.callback.failed")}</p>`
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
        process.stderr.write(`${message("auth.openLink")}\n`);
        return;
      }
      Effect.runFork(
        browse(url.toString()).pipe(
          Effect.tap((opened) =>
            opened ? Effect.void : stderr(`${message("auth.noBrowser")}\n`)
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
      const result = yield* makeOAuthSession(sessionOptions(options))
        .signIn({
          authorize: (url) =>
            awaitRedirect(server, port, url, redirectUri, options, answered),
          cancelled: () =>
            readLogoutMarker(options).pipe(
              Effect.map((epoch) => epoch !== logoutEpochAtStart),
              onThisMachine
            ),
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
  override readonly message = message("auth.noCallbackPort");
}

const portTaken = (error: unknown) =>
  (error as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";

export const login = Effect.fn("login")(function* (
  options: ClientOptions & { browser?: boolean }
) {
  const logoutEpochAtStart = yield* readLogoutMarker(options);
  for (const port of SIGN_IN_PORTS) {
    const result = yield* signInOn(port, options, logoutEpochAtStart);
    if (Result.isSuccess(result)) {
      return message("auth.loggedIn");
    }
    if (!portTaken(result.failure)) {
      return yield* Effect.fail(result.failure);
    }
  }
  return yield* new NoCallbackPort();
});
