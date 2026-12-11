import type * as NodeServices from "@effect/platform-node/NodeServices";
import { Data, Effect, Option } from "effect";
import { Argument, Flag, GlobalFlag } from "effect/cli";
import type { TeakClient } from "teak-sdk/effect";
import { InputProblemsError, InvalidArgumentError } from "./errors";
import { readApiKey } from "./files";
import { canPrompt } from "./mode";
import {
  type GlobalOptions,
  setCommandChangesData,
  teakClientLayer,
  traced,
} from "./runtime";

// What every command is built from: the global flags, flags whose values are
// checked by the CLI's own parsers, and `action`, which turns a command's
// parsed input into the plain options its work reads and reports failures
// with the command that ran.

/** A value the CLI's parser refused; every one is reported together. */
export class Problem {
  readonly message: string;

  constructor(message: string) {
    this.message = message;
  }
}

/** Effect's own wording for a bad flag value, with the parser's reason. */
const problemFor = (name: string, value: string, error: unknown) =>
  new Problem(
    `Invalid value for flag --${name}: "${value}". ${
      error instanceof Error ? error.message : String(error)
    }`
  );

const checking =
  <A>(name: string, parse: (value: string) => A) =>
  (value: string): A | Problem => {
    try {
      return parse(value);
    } catch (error) {
      if (error instanceof InvalidArgumentError) {
        return problemFor(name, value, error);
      }
      throw error;
    }
  };

interface FlagHelp {
  alias?: string;
  hidden?: boolean;
  metavar?: string;
}

const described = <A>(
  flag: Flag.Flag<A>,
  description: string,
  help: FlagHelp
): Flag.Flag<A> => {
  let result = flag.pipe(Flag.withDescription(description));
  if (help.alias) {
    result = result.pipe(Flag.withAlias(help.alias));
  }
  if (help.metavar) {
    result = result.pipe(Flag.withMetavar(help.metavar));
  }
  return help.hidden ? result.pipe(Flag.withHidden) : result;
};

/** `--name <value>`, optional. */
export const text = (name: string, description: string, help: FlagHelp = {}) =>
  described(Flag.String(name), description, help).pipe(Flag.optional);

/** `--name`, off unless given. */
export const toggle = (
  name: string,
  description: string,
  help: FlagHelp = {}
) =>
  described(
    Flag.Boolean(name).pipe(Flag.withoutNegation),
    description,
    help
  ).pipe(Flag.withDefault(false));

/** `--name <value>` read by one of the CLI's parsers, optional. */
export const parsed = <A>(
  name: string,
  description: string,
  parse: (value: string) => A,
  help: FlagHelp = {}
) =>
  described(
    Flag.String(name).pipe(Flag.map(checking(name, parse))),
    description,
    help
  ).pipe(Flag.optional);

/** `--name <value>`, repeatable; each value read by `parse`. */
export const repeated = <A = string>(
  name: string,
  description: string,
  parse: (value: string) => A = (value) => value as A,
  help: FlagHelp = {}
) =>
  described(
    Flag.String(name).pipe(Flag.map(checking(name, parse))),
    description,
    help
  ).pipe(Flag.atLeast(0));

/** `<name>`: a required argument. */
export const required = (name: string, description: string) =>
  Argument.String(name).pipe(Argument.withDescription(description));

/** `[name]`: an argument that can be left out. */
export const optionalArgument = (name: string, description: string) =>
  required(name, description).pipe(Argument.optional);

/** `<name...>`: one or more. */
export const variadic = (name: string, description: string) =>
  required(name, description).pipe(Argument.atLeast(1));

export const Json = GlobalFlag.Setting("json")({
  flag: Flag.Boolean("json").pipe(
    Flag.withoutNegation,
    Flag.withDescription("print one JSON document on stdout"),
    Flag.withDefault(false)
  ),
});

export const Fields = GlobalFlag.Setting("fields")({
  flag: text("fields", "with --json, keep only these keys, e.g. id,url,tags", {
    metavar: "names",
  }),
});

export const ApiKey = GlobalFlag.Setting("api-key")({
  flag: text(
    "api-key",
    "Teak API key, or - to read it from stdin (or set TEAK_API_KEY; a key in a flag is visible to other processes)",
    { metavar: "key" }
  ),
});

// No default here: TEAK_API_URL is read where the URL is used, so apiUrl is
// set only when someone passed --api-url.
export const ApiUrl = GlobalFlag.Setting("api-url")({
  flag: text("api-url", "Teak API base URL (same as TEAK_API_URL)", {
    metavar: "URL",
  }),
});

export const Trace = GlobalFlag.Setting("trace")({
  flag: Flag.Boolean("trace").pipe(
    Flag.withoutNegation,
    Flag.withDescription(
      "send this command's trace to Teak and print its id (or set TEAK_OTLP_URL)"
    ),
    Flag.withDefault(false)
  ),
});

export const GLOBAL_SETTINGS = [Json, Fields, ApiKey, ApiUrl, Trace] as const;

/** A parsed input as plain values: no Options, no refused values. */
export type Plain<T> = {
  -readonly [K in keyof T]: PlainValue<T[K]>;
};
type PlainValue<V> =
  V extends Option.Option<infer A>
    ? PlainValue<A> | undefined
    : V extends ReadonlyArray<infer A>
      ? PlainValue<A>[]
      : Exclude<V, Problem>;

const plainValue = (value: unknown, problems: string[]): unknown => {
  if (Option.isOption(value)) {
    return plainValue(Option.getOrUndefined(value), problems);
  }
  if (value instanceof Problem) {
    problems.push(value.message);
    return;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => plainValue(item, problems))
      .filter((item) => item !== undefined);
  }
  return value;
};

export const plain = <T extends object>(input: T, problems: string[]) =>
  Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      plainValue(value, problems),
    ])
  ) as Plain<T>;

const fieldNames = (value: string) =>
  value
    .split(",")
    .map((field) => field.trim())
    .filter(Boolean);

/** The global flags as the options every command's work reads. */
const globalOptions = Effect.gen(function* () {
  const problems: string[] = [];
  const json = yield* Json;
  const fieldsText = Option.getOrUndefined(yield* Fields);
  const fields = fieldsText === undefined ? undefined : fieldNames(fieldsText);
  if (fieldsText !== undefined && fields?.length === 0) {
    problems.push(
      problemFor(
        "fields",
        fieldsText,
        new Error("fields must be names such as id,url")
      ).message
    );
  }
  if (fields && !json) {
    problems.push("--fields works with --json");
  }
  const options: GlobalOptions = {
    apiKey: Option.getOrUndefined(yield* ApiKey),
    apiUrl: Option.getOrUndefined(yield* ApiUrl),
    fields,
    json,
    trace: yield* Trace,
  };
  return { options, problems };
});

/** What a failing command reports beside its error. */
export class CommandFailed extends Data.TaggedError("CommandFailed")<{
  readonly cause: unknown;
  /** The command that ran, such as "cards get". */
  readonly command: string;
  /** The ids it was given, when its first argument takes ids. */
  readonly ids?: string[];
  readonly options: GlobalOptions;
}> {}

const idsOf = (input: Record<string, unknown>) => {
  for (const key of ["id", "ids", "cardId"]) {
    const value = input[key];
    if (typeof value === "string") {
      return [value];
    }
    if (Array.isArray(value)) {
      return value.map(String);
    }
  }
};

/**
 * A command's work: an Effect (it may ask for the Teak client and the Node
 * services), or a Promise from older handlers.
 */
type Work<T> = (
  options: GlobalOptions & Plain<T>
) => Effect.Effect<unknown, unknown, WorkServices> | Promise<unknown>;

/** What a command's work may ask for: the Teak client and Node's services. */
export type WorkServices = TeakClient | NodeServices.NodeServices;

/**
 * A command's handler: its input as plain options merged with the global
 * ones, every refused value reported at once before any request, then the
 * work, whose failure carries the command and the ids it was given.
 */
export const action =
  <T extends object>(command: string, work: Work<T>, changesData = false) =>
  (input: T) =>
    Effect.gen(function* () {
      setCommandChangesData(changesData);
      const global = yield* globalOptions;
      const problems = [...global.problems];
      const values = plain(input, problems);
      const options = { ...global.options, ...values };
      const fail = (cause: unknown) =>
        new CommandFailed({
          cause,
          command,
          ids: idsOf(values as Record<string, unknown>),
          options,
        });
      // Bad values first, in the order they were declared, then --fields.
      problems.push(...problems.splice(0, global.problems.length));
      if (problems.length > 0) {
        return yield* fail(new InputProblemsError(problems));
      }
      if (options.apiKey === "-") {
        options.apiKey = yield* readApiKey(canPrompt()).pipe(
          Effect.mapError(fail)
        );
      }
      const run = Effect.suspend(() => {
        const result = work(options);
        return Effect.isEffect(result)
          ? result
          : Effect.tryPromise({ try: async () => await result, catch: fail });
      });
      yield* run.pipe(
        Effect.provide(teakClientLayer(options)),
        traced(command, options),
        Effect.catchDefect((defect) => Effect.fail(defect)),
        Effect.mapError((error) =>
          error instanceof CommandFailed ? error : fail(error)
        )
      );
    });
