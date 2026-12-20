import {
  type MessageFormatElement,
  parse,
  TYPE,
} from "@formatjs/icu-messageformat-parser";
import { printAST } from "@formatjs/icu-messageformat-parser/printer.js";

const ACCENTED: Record<string, string> = {
  a: "á",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "î",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  n: "ñ",
  o: "ö",
  p: "þ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "û",
  w: "ŵ",
  y: "ý",
  z: "ž",
  A: "Å",
  C: "Ç",
  D: "Ð",
  E: "É",
  G: "Ĝ",
  I: "Î",
  L: "Ļ",
  N: "Ñ",
  O: "Ö",
  S: "Š",
  T: "Ţ",
  U: "Û",
  Y: "Ý",
};

const accent = (text: string) =>
  Array.from(text, (character) => ACCENTED[character] ?? character).join("");

const pseudoElements = (
  elements: MessageFormatElement[]
): MessageFormatElement[] =>
  elements.map((element) => {
    if (element.type === TYPE.literal) {
      return { ...element, value: accent(element.value) };
    }
    if (element.type === TYPE.tag) {
      return { ...element, children: pseudoElements(element.children) };
    }
    if (element.type === TYPE.plural || element.type === TYPE.select) {
      return {
        ...element,
        options: Object.fromEntries(
          Object.entries(element.options).map(([key, option]) => [
            key,
            { ...option, value: pseudoElements(option.value) },
          ])
        ),
      };
    }
    return element;
  });

const visibleLength = (elements: MessageFormatElement[]): number =>
  elements.reduce((length, element) => {
    if (element.type === TYPE.literal) {
      return length + element.value.length;
    }
    if (element.type === TYPE.tag) {
      return length + visibleLength(element.children);
    }
    if (element.type === TYPE.plural || element.type === TYPE.select) {
      const branch = element.options.other ?? Object.values(element.options)[0];
      return length + (branch ? visibleLength(branch.value) : 0);
    }
    return length;
  }, 0);

export const pseudoLocalize = (message: string): string => {
  const ast = parse(message, { ignoreTag: false });
  const printed = printAST(pseudoElements(ast));
  const padding = "~".repeat(Math.max(1, Math.round(visibleLength(ast) * 0.4)));
  return `[${printed} ${padding}]`;
};

interface Catalog {
  [key: string]: string | Catalog;
}

export const pseudoLocalizeMessages = <T extends Catalog>(messages: T): T =>
  Object.fromEntries(
    Object.entries(messages).map(([key, value]) => [
      key,
      typeof value === "string"
        ? pseudoLocalize(value)
        : pseudoLocalizeMessages(value),
    ])
  ) as T;

// icu-minify's compiled form (the web app's build compiles its catalogs:
// apps/web/scripts/precompileMessagesPlugin.ts). A message is a string or a
// list of parts; a part is a string, 0 for a plural's `#`, or an array:
// `[name]` an argument, `[name, type, options]` a select (1), plural (2),
// selectordinal (3) or number/date/time format (4-6), and `[tag, ...parts]`
// a rich text tag.
type CompiledMessage = string | 0 | readonly CompiledPart[];
type CompiledPart = string | 0 | readonly unknown[];

const SELECT = 1;
const SELECT_ORDINAL = 3;

const isBranching = (type: unknown) =>
  typeof type === "number" && type >= SELECT && type <= SELECT_ORDINAL;

const isTag = (type: unknown) =>
  type !== undefined && (typeof type !== "number" || type === 0);

const pseudoPart = (part: CompiledPart): CompiledPart => {
  if (typeof part === "string") {
    return accent(part);
  }
  if (part === 0) {
    return part;
  }
  const [name, type, ...rest] = part;
  if (isTag(type)) {
    return [
      name,
      ...[type, ...rest].map((child) => pseudoPart(child as CompiledPart)),
    ];
  }
  if (isBranching(type)) {
    const options = rest[0] as Record<string, CompiledMessage>;
    return [
      name,
      type,
      Object.fromEntries(
        Object.entries(options).map(([key, option]) => [
          key,
          pseudoCompiledMessage(option),
        ])
      ),
      ...rest.slice(1),
    ];
  }
  return part;
};

const pseudoCompiledMessage = (message: CompiledMessage): CompiledMessage =>
  typeof message === "string" || message === 0
    ? (pseudoPart(message as CompiledPart) as CompiledMessage)
    : message.map(pseudoPart);

const partLength = (part: CompiledPart): number => {
  if (typeof part === "string") {
    return part.length;
  }
  if (part === 0) {
    return 0;
  }
  const [, type, ...rest] = part;
  if (isTag(type)) {
    return [type, ...rest].reduce<number>(
      (length, child) => length + partLength(child as CompiledPart),
      0
    );
  }
  if (isBranching(type)) {
    const options = rest[0] as Record<string, CompiledMessage>;
    const branch = options.other ?? Object.values(options)[0];
    return branch === undefined ? 0 : compiledLength(branch);
  }
  return 0;
};

const compiledLength = (message: CompiledMessage): number =>
  typeof message === "string" || message === 0
    ? partLength(message)
    : message.reduce<number>((length, part) => length + partLength(part), 0);

/** `pseudoLocalize`, for a message already compiled by icu-minify. */
export const pseudoLocalizeCompiled = (
  message: CompiledMessage
): CompiledMessage => {
  const padding = "~".repeat(
    Math.max(1, Math.round(compiledLength(message) * 0.4))
  );
  const pseudo = pseudoCompiledMessage(message);
  return typeof pseudo === "string"
    ? `[${pseudo} ${padding}]`
    : ["[", ...(pseudo === 0 ? [pseudo] : pseudo), ` ${padding}]`];
};

/**
 * The pseudo-locale's catalog, from English as ICU text or, in the web
 * app's build, as compiled messages.
 */
export const pseudoMessagesFor = <T extends object>(english: T): T => {
  const walk = (catalog: object): object =>
    Object.fromEntries(
      Object.entries(catalog).map(([key, value]) => {
        if (typeof value === "string") {
          return [key, pseudoLocalize(value)];
        }
        if (Array.isArray(value)) {
          return [key, pseudoLocalizeCompiled(value as CompiledMessage)];
        }
        return [key, walk(value as object)];
      })
    );
  return walk(english) as T;
};
