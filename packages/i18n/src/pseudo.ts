import {
  type MessageFormatElement,
  parse,
  TYPE,
} from "@formatjs/icu-messageformat-parser";
import { printAST } from "@formatjs/icu-messageformat-parser/printer.js";
import { Effect } from "effect";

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

interface Compiled {
  [key: string]: unknown;
}

const hasCompiledMessage = (catalog: Compiled): boolean =>
  Object.values(catalog).some((value) =>
    Array.isArray(value)
      ? true
      : typeof value === "object" &&
        value !== null &&
        hasCompiledMessage(value as Compiled)
  );

const compileCatalog = (
  catalog: Catalog,
  compile: (message: string) => unknown
): Compiled =>
  Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === "string"
        ? compile(value)
        : compileCatalog(value, compile),
    ])
  );

/**
 * The pseudo-locale's catalog. The web app's build compiles its catalogs
 * (apps/web/scripts/precompileMessagesPlugin.ts), so there English comes
 * as compiled arrays: the pseudo-locale reads the ICU text instead
 * (`en.json?source`, which the build leaves alone) and compiles its own
 * result the same way.
 */
export const pseudoMessagesFor = <T extends object>(
  english: T
): Effect.Effect<T> =>
  hasCompiledMessage(english as Compiled)
    ? Effect.all([
        Effect.promise(() => import("../messages/en.json?source")),
        Effect.promise(() => import("icu-minify/compile")),
      ]).pipe(
        Effect.map(
          ([{ default: source }, { default: compile }]) =>
            compileCatalog(
              pseudoLocalizeMessages(source as Catalog),
              compile
            ) as T
        )
      )
    : Effect.sync(
        () => pseudoLocalizeMessages(english as unknown as Catalog) as T
      );
