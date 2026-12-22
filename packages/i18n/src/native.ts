import {
  type MessageFormatElement,
  parse,
  TYPE,
} from "@formatjs/icu-messageformat-parser";
import { Data, Effect, Result } from "effect";
import { flattenCatalog } from "./catalog";
import { type Locale, SUPPORTED_LOCALES } from "./locales";

/**
 * The Apple and Android apps read text from catalogs generated out of
 * `packages/i18n`: the native catalogs (`messages/native/<locale>.json`, with
 * the `native`, `apple` and `android` namespaces) plus the web keys below,
 * which mean the same on every client.
 */
export const SHARED_WEB_NAMESPACES = [
  "common",
  "errors",
  "cards.types",
  "search.colorHues",
  "search.suggestions",
  "search.visualStyles",
  "settings.language",
] as const;

/** Plural categories the platforms support. ICU `=0` style options aren't. */
const PLURAL_CATEGORIES = ["zero", "one", "two", "few", "many", "other"];

export type Segment = { text: string } | { arg: string } | { count: true };

export type NativeMessage =
  | { kind: "plain"; segments: Segment[] }
  | { kind: "plural"; forms: Record<string, Segment[]> };

export interface Arguments {
  count?: string;
  names: string[];
}

/** Text the platforms' own catalogs can't hold, or a placeholder it lacks. */
export class NativeTextRefused extends Data.TaggedError("NativeTextRefused")<{
  readonly message: string;
}> {}

const unsupported = (what: string) =>
  Result.fail(
    new NativeTextRefused({
      message: `${what} isn't supported in native text: use plain {placeholders} and at most one plural`,
    })
  );

interface Walk {
  after: MessageFormatElement[];
  before: MessageFormatElement[];
  plural?: { arg: string; forms: Record<string, MessageFormatElement[]> };
}

const pluralForms = (
  options: Record<string, { value: MessageFormatElement[] }>
): Result.Result<Record<string, MessageFormatElement[]>, NativeTextRefused> => {
  const other = Object.keys(options).find(
    (category) => !PLURAL_CATEGORIES.includes(category)
  );
  return other === undefined
    ? Result.succeed(
        Object.fromEntries(
          Object.entries(options).map(([category, { value }]) => [
            category,
            value,
          ])
        )
      )
    : unsupported(`The plural option "${other}"`);
};

const splitAtPlural = (
  elements: MessageFormatElement[]
): Result.Result<Walk, NativeTextRefused> =>
  Result.gen(function* () {
    const walk: Walk = { before: [], after: [] };
    for (const element of elements) {
      if (element.type === TYPE.plural) {
        if (walk.plural) {
          return yield* unsupported("A second plural");
        }
        if (element.pluralType === "ordinal" || element.offset) {
          return yield* unsupported("An ordinal or offset plural");
        }
        walk.plural = {
          arg: element.value,
          forms: yield* pluralForms(element.options),
        };
      } else if (walk.plural) {
        walk.after.push(element);
      } else {
        walk.before.push(element);
      }
    }
    return walk;
  });

const segmentOf =
  (count: string | undefined) =>
  (
    element: MessageFormatElement
  ): Result.Result<Segment, NativeTextRefused> => {
    switch (element.type) {
      case TYPE.literal:
        return Result.succeed({ text: element.value });
      case TYPE.pound:
        return count
          ? Result.succeed({ count: true })
          : unsupported("# outside a plural");
      case TYPE.argument:
        return Result.succeed(
          element.value === count ? { count: true } : { arg: element.value }
        );
      case TYPE.plural:
        return unsupported("A plural inside a plural");
      case TYPE.select:
        return unsupported("A select");
      case TYPE.tag:
        return unsupported("A tag (rich text)");
      default:
        return unsupported("A number, date or time format");
    }
  };

const segmentsOf = (
  elements: MessageFormatElement[],
  count: string | undefined
): Result.Result<Segment[], NativeTextRefused> =>
  Result.all(elements.map(segmentOf(count)));

const parsedText = (
  message: string
): Result.Result<MessageFormatElement[], NativeTextRefused> =>
  Result.try({
    try: () => parse(message, { ignoreTag: false }),
    catch: (error) =>
      new NativeTextRefused({
        message: error instanceof Error ? error.message : String(error),
      }),
  });

const messageOf = (
  walk: Walk
): Result.Result<NativeMessage, NativeTextRefused> =>
  Result.gen(function* () {
    if (!walk.plural) {
      return {
        kind: "plain",
        segments: yield* segmentsOf(walk.before, undefined),
      };
    }
    const { arg, forms } = walk.plural;
    if (!("other" in forms)) {
      return yield* unsupported("A plural without `other`");
    }
    const before = yield* segmentsOf(walk.before, arg);
    const after = yield* segmentsOf(walk.after, arg);
    const written: Record<string, Segment[]> = {};
    for (const [category, elements] of Object.entries(forms)) {
      written[category] = [
        ...before,
        ...(yield* segmentsOf(elements, arg)),
        ...after,
      ];
    }
    return { kind: "plural", forms: written };
  });

/** A catalog message as the platforms can hold it, or why they can't. */
export const checkNativeMessage = (
  message: string
): Result.Result<NativeMessage, NativeTextRefused> =>
  parsedText(message).pipe(
    Result.flatMap(splitAtPlural),
    Result.flatMap(messageOf)
  );

/** `checkNativeMessage` for code that isn't an Effect: throws the refusal. */
export const parseNativeMessage = (message: string): NativeMessage =>
  Result.getOrThrow(checkNativeMessage(message));

/** The placeholders an English message takes, in the order they appear. */
export const checkArguments = (
  english: string
): Result.Result<Arguments, NativeTextRefused> =>
  Result.gen(function* () {
    const walk = yield* parsedText(english).pipe(Result.flatMap(splitAtPlural));
    const message = yield* messageOf(walk);
    const forms =
      message.kind === "plain"
        ? [message.segments]
        : Object.values(message.forms);
    const names = [
      ...new Set(
        forms
          .flat()
          .flatMap((segment) => ("arg" in segment ? [segment.arg] : []))
      ),
    ];
    return walk.plural ? { count: walk.plural.arg, names } : { names };
  });

export interface NativeCatalogs {
  arguments: Map<string, Arguments>;
  messages: Record<Locale, Map<string, string>>;
}

const readJson = (path: string) =>
  Effect.promise(() => Bun.file(path).json()).pipe(Effect.map(flattenCatalog));

export const nativeCatalogs = (
  messagesDir: string,
  platform: "apple" | "android"
): Effect.Effect<NativeCatalogs, NativeTextRefused> =>
  Effect.gen(function* () {
    const include = (key: string) =>
      key.startsWith("native.") ||
      key.startsWith(`${platform}.`) ||
      SHARED_WEB_NAMESPACES.some((namespace) =>
        key.startsWith(`${namespace}.`)
      );
    const messages = {} as Record<Locale, Map<string, string>>;
    for (const locale of SUPPORTED_LOCALES) {
      const web = yield* readJson(`${messagesDir}/${locale}.json`);
      const native = yield* readJson(`${messagesDir}/native/${locale}.json`);
      messages[locale] = new Map(
        [...web, ...native].filter(([key]) => include(key))
      );
    }
    const args = new Map<string, Arguments>();
    for (const [key, message] of messages.en) {
      args.set(key, yield* Effect.fromResult(checkArguments(message)));
    }
    return { messages, arguments: args };
  });

export const loadNativeCatalogs = (
  messagesDir: string,
  platform: "apple" | "android"
): Promise<NativeCatalogs> =>
  Effect.runPromise(nativeCatalogs(messagesDir, platform));

/** Where a placeholder's value comes in the platform's argument list, from 1. */
export const checkPosition = (
  args: Arguments,
  segment: Segment
): Result.Result<number, NativeTextRefused> => {
  if ("count" in segment) {
    return Result.succeed(1);
  }
  if (!("arg" in segment)) {
    return Result.fail(
      new NativeTextRefused({ message: "Text has no position" })
    );
  }
  const index = args.names.indexOf(segment.arg);
  return index === -1
    ? Result.fail(
        new NativeTextRefused({
          message: `Unknown placeholder {${segment.arg}}`,
        })
      )
    : Result.succeed((args.count ? 1 : 0) + index + 1);
};

/** `checkPosition` for code that isn't an Effect: throws the refusal. */
export const position = (args: Arguments, segment: Segment): number =>
  Result.getOrThrow(checkPosition(args, segment));

export interface TranslationCall {
  count: boolean;
  key: string;
  line: number;
  values: number;
}

const skipString = (source: string, start: number): number => {
  let index = start + 1;
  while (index < source.length && source[index] !== '"') {
    if (source[index] === "\\" && source[index + 1] === "(") {
      index = skipGroup(source, index + 1);
    } else if (source[index] === "$" && source[index + 1] === "{") {
      index = skipGroup(source, index + 1);
    } else {
      index += source[index] === "\\" ? 2 : 1;
    }
  }
  return index + 1;
};

const OPEN = "([{";
const CLOSE = ")]}";

const skipGroup = (source: string, start: number): number => {
  let depth = 0;
  let index = start;
  while (index < source.length) {
    const char = source[index] as string;
    if (char === '"') {
      index = skipString(source, index);
      continue;
    }
    if (OPEN.includes(char)) {
      depth += 1;
    } else if (CLOSE.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
    index += 1;
  }
  return index;
};

const splitArguments = (inner: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  let index = 0;
  while (index < inner.length) {
    const char = inner[index] as string;
    if (char === '"') {
      const end = skipString(inner, index);
      current += inner.slice(index, end);
      index = end;
      continue;
    }
    if (OPEN.includes(char)) {
      depth += 1;
    } else if (CLOSE.includes(char)) {
      depth -= 1;
    }
    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
    index += 1;
  }
  if (current.trim()) {
    parts.push(current.trim());
  }
  return parts;
};

/**
 * Every call in Swift or Kotlin source that reads a catalog key written out
 * in full, such as `tr("native.library.title", count: n, name)`. Keys built
 * at runtime (`"native.done.\(verb)"`) are skipped.
 */
export const findTranslationCalls = (
  source: string,
  callees: string[]
): TranslationCall[] => {
  const calls: TranslationCall[] = [];
  const pattern = new RegExp(
    `(?<![\\w])(?:${callees.map((callee) => callee.replaceAll(".", "\\.")).join("|")})\\(\\s*"`,
    "g"
  );
  for (const match of source.matchAll(pattern)) {
    const lineStart = source.lastIndexOf("\n", match.index) + 1;
    if (/^\s*(\/\/|\*|\/\*)/.test(source.slice(lineStart, match.index))) {
      continue;
    }
    const open = (match.index ?? 0) + match[0].lastIndexOf("(");
    const end = skipGroup(source, open);
    const [first = "", ...rest] = splitArguments(
      source.slice(open + 1, end - 1)
    );
    const key = first.slice(1, -1);
    if (key.includes("\\(") || key.includes("$")) {
      continue;
    }
    const isCount = (part: string) => /^count\s*[:=]/.test(part);
    calls.push({
      key,
      line: source.slice(0, match.index).split("\n").length,
      count: rest.some(isCount),
      values: rest.filter((part) => !isCount(part)).length,
    });
  }
  return calls;
};

export const checkTranslationCall = (
  call: TranslationCall,
  args: Map<string, Arguments>
): string | undefined => {
  const expected = args.get(call.key);
  if (!expected) {
    return `unknown key ${call.key}`;
  }
  if (Boolean(expected.count) !== call.count) {
    return expected.count
      ? `${call.key} has a plural and needs a count`
      : `${call.key} has no plural, so it takes no count`;
  }
  if (expected.names.length !== call.values) {
    return `${call.key} takes ${expected.names.length} value(s) (${expected.names.join(", ")}), not ${call.values}`;
  }
  return undefined;
};
