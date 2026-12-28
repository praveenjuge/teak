import { Result } from "effect";
import type {
  createTranslator as coreTranslator,
  NamespaceKeys,
  NestedKeyOf,
} from "use-intl/core";
import formatMessage from "use-intl/format-message";

// use-intl's own translator (`use-intl/core`) runs React's code to key rich
// text, so an app that uses it ships React. This one has its types and formats
// with its `format-message`, which the web app's build swaps for the one that
// reads compiled messages.

type AnyMessages = NonNullable<
  Parameters<typeof coreTranslator>[0]["messages"]
>;
type Translator<
  M extends AnyMessages,
  N extends NamespaceKeys<M, NestedKeyOf<M>>,
> = ReturnType<typeof coreTranslator<M, N>>;
type FormatOptions = Parameters<typeof formatMessage>[3];
type Values = Parameters<typeof formatMessage>[2];

/** `make`, keeping what it made for the same arguments. */
const kept = <Args extends readonly unknown[], A>(
  make: (...args: Args) => A
) => {
  const made = new Map<string, A>();
  return (...args: Args): A => {
    const key = JSON.stringify(args);
    const value = made.get(key) ?? make(...args);
    made.set(key, value);
    return value;
  };
};

// One set for every translator, since each component makes one as it mounts.
// Entries are keyed by the message text, locale and formats, never the values,
// so sharing them is safe.
const shared = {
  cache: {
    dateTime: {},
    displayNames: {},
    list: {},
    message: {},
    number: {},
    pluralRules: {},
    relativeTime: {},
  },
  formatters: {
    getDateTimeFormat: kept(
      (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) =>
        new Intl.DateTimeFormat(...args)
    ),
    getNumberFormat: kept(
      (...args: ConstructorParameters<typeof Intl.NumberFormat>) =>
        new Intl.NumberFormat(...args)
    ),
    getPluralRules: kept(
      (...args: ConstructorParameters<typeof Intl.PluralRules>) =>
        new Intl.PluralRules(...args)
    ),
  },
} as unknown as Pick<FormatOptions, "cache" | "formatters">;

/** The value at a dotted path, or undefined. */
const at = (messages: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (found, part) =>
        typeof found === "object" && found !== null
          ? (found as Record<string, unknown>)[part]
          : undefined,
      messages
    );

/**
 * Formats the messages of `namespace`, or of the whole catalog. One that is
 * missing or can't be formatted shows its key and is told to `onError`.
 */
export const createTranslator = <
  M extends AnyMessages,
  const N extends NamespaceKeys<M, NestedKeyOf<M>> = never,
>({
  locale,
  messages,
  namespace,
  onError,
}: {
  readonly locale: string;
  readonly messages: M;
  readonly namespace?: N;
  readonly onError: (error: Error) => void;
}): Translator<M, N> => {
  const pathOf = (key: string) => (namespace ? `${namespace}.${key}` : key);
  const find = (key: string) => at(messages, pathOf(key));
  const failed = (key: string, error: unknown) => {
    onError(error instanceof Error ? error : new Error(String(error)));
    return pathOf(key);
  };
  const format = (key: string, values?: Values) => {
    const path = pathOf(key);
    const message = find(key);
    if (message === undefined) {
      return failed(key, `MISSING_MESSAGE: ${path} (${locale})`);
    }
    return Result.getOrElse(
      Result.try(() =>
        formatMessage(path, message as string, values, { ...shared, locale })
      ),
      (error) => failed(key, error)
    );
  };
  const text = (key: string, values?: Values) => {
    const result = format(key, values);
    return typeof result === "string"
      ? result
      : failed(key, `INVALID_MESSAGE: ${pathOf(key)} isn't plain text`);
  };
  return Object.assign(text.bind(null), {
    has: (key: string) => find(key) !== undefined,
    markup: text,
    raw: find,
    rich: format,
  }) as unknown as Translator<M, N>;
};
