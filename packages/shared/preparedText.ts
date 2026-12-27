/**
 * Articles and text files as the Core Worker prepares them: Markdown already
 * parsed and code already coloured, so the apps only draw. Kept free of the
 * parser and the grammars, which only the backend loads
 * (`preparedMarkdown.ts`, `apps/core-worker/src/preparedText`).
 *
 * A change old clients can't draw needs a new version in the path.
 */

export const FILES_PREPARED_PATH = "/__prepared/v1" as const;

/** The highlight.js grammars Teak colours code with. */
export const CODE_GRAMMARS = [
  "css",
  "javascript",
  "json",
  "markdown",
  "typescript",
  "xml",
] as const;
export type CodeGrammar = (typeof CODE_GRAMMARS)[number];

/**
 * How to read a stored text: a link's article, a Markdown file, or code. An
 * article's code blocks stay plain, and it may be longer than a file.
 */
export type PreparedView =
  | { kind: "article" }
  | { kind: "code"; grammar: CodeGrammar | null }
  | { kind: "markdown" };

export const PREPARED_MAX_BYTES = {
  article: 2.5 * 1024 * 1024,
  code: 1024 * 1024,
  markdown: 1024 * 1024,
} as const satisfies Record<PreparedView["kind"], number>;

const LANGUAGE_GRAMMARS: Record<string, CodeGrammar> = {
  css: "css",
  html: "xml",
  javascript: "javascript",
  js: "javascript",
  json: "json",
  jsx: "javascript",
  markdown: "markdown",
  markup: "xml",
  mdx: "xml",
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
};

export const grammarFor = (language: string | undefined): CodeGrammar | null =>
  language && Object.hasOwn(LANGUAGE_GRAMMARS, language)
    ? (LANGUAGE_GRAMMARS[language] ?? null)
    : null;

/** The view of a file, by its format; null for one that isn't shown as text. */
export const preparedFileView = (
  format: { language?: string; preview: string } | null | undefined
): PreparedView | null => {
  if (format?.preview === "markdown") {
    return { kind: "markdown" };
  }
  return format?.preview === "source"
    ? { grammar: grammarFor(format.language), kind: "code" }
    : null;
};

const viewSegment = (view: PreparedView): string =>
  view.kind === "code" ? `code-${view.grammar ?? "plain"}` : view.kind;

const VIEWS = new Map<string, PreparedView>(
  (
    [
      { kind: "article" },
      { kind: "markdown" },
      { grammar: null, kind: "code" },
      ...CODE_GRAMMARS.map((grammar) => ({ grammar, kind: "code" }) as const),
    ] satisfies PreparedView[]
  ).map((view) => [viewSegment(view), view])
);

const CODE_LANGUAGE = /^code-([a-z]{1,20})$/u;

/** A code view may name the file's language: the apps don't know grammars. */
const viewOf = (segment: string): PreparedView | null => {
  const language = CODE_LANGUAGE.exec(segment)?.[1];
  return (
    VIEWS.get(segment) ??
    (language ? { grammar: grammarFor(language), kind: "code" } : null)
  );
};

/**
 * The prepared version of a stored text, from its own signed link: the same
 * signature covers both, since both show the same file.
 */
export const preparedTextUrl = (
  signedUrl: string,
  view: PreparedView
): string => {
  const url = new URL(signedUrl);
  url.pathname = `${FILES_PREPARED_PATH}/${viewSegment(view)}${url.pathname}`;
  return url.toString();
};

export const parsePreparedTextPath = (
  pathname: string
): { path: string; view: PreparedView } | null => {
  const rest = pathname.slice(FILES_PREPARED_PATH.length + 1);
  const slash = rest.indexOf("/");
  const view = viewOf(rest.slice(0, slash));
  return pathname.startsWith(`${FILES_PREPARED_PATH}/`) && slash > 0 && view
    ? { path: rest.slice(slash), view }
    : null;
};

/** What a piece of code is, which each app gives a colour. */
export const CODE_COLORS = [
  "plain",
  "comment",
  "keyword",
  "number",
  "string",
  "title",
  "type",
  "selector",
] as const;
export type CodeColor = (typeof CODE_COLORS)[number];

/**
 * Code's colours, as pairs over its text: a length in UTF-16 units, then an
 * index into `CODE_COLORS`. Null for code that isn't coloured.
 */
export type CodeColors = number[] | null;

export const colorRuns = (
  code: string,
  colors: CodeColors
): { color: CodeColor; text: string }[] => {
  if (!colors) {
    return [{ color: "plain", text: code }];
  }
  const runs: { color: CodeColor; text: string }[] = [];
  let start = 0;
  for (let index = 0; index + 1 < colors.length; index += 2) {
    const end = start + (colors[index] ?? 0);
    runs.push({
      color: CODE_COLORS[colors[index + 1] ?? 0] ?? "plain",
      text: code.slice(start, end),
    });
    start = end;
  }
  return runs;
};

export const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

type PlainTag =
  | (typeof HEADING_TAGS)[number]
  | "blockquote"
  | "code"
  | "del"
  | "em"
  | "p"
  | "strong"
  | "table"
  | "tbody"
  | "thead"
  | "tr"
  | "ul";

/**
 * Markdown as the apps draw it. Strings are text, line breaks between blocks
 * included: together they are the text highlights anchor to
 * (`highlights/readerText.ts`), so an app draws all of them, in order.
 */
export type PreparedNode =
  | string
  | { children: PreparedNode[]; tag: PlainTag }
  | { children: PreparedNode[]; href: string; tag: "a" }
  | { children: PreparedNode[]; start: number; tag: "ol" }
  /** `task` when a checkbox (`check`) opens the item. */
  | { children: PreparedNode[]; tag: "li"; task: boolean }
  | {
      align: "center" | "left" | "right" | null;
      children: PreparedNode[];
      tag: "td" | "th";
    }
  | { tag: "br" | "hr" }
  | { checked: boolean; tag: "check" }
  /** `src` may name one of the article's own images (`articleImageToken`). */
  | { alt: string; src: string; tag: "img"; title: string | null }
  | { code: string; colors: CodeColors; language: string | null; tag: "pre" }
  /** A footnote's number, and which of the references to it this is. */
  | { id: string; nth: number; number: number; tag: "noteRef" }
  | { id: string; nth: number; tag: "noteBack" }
  | { children: PreparedNode[]; id: string; tag: "note" }
  /** The footnotes, as a list under a label of its own. */
  | { children: PreparedNode[]; tag: "notes" };

export type PreparedElement = Exclude<PreparedNode, string>;

export interface PreparedMarkdown {
  /** The text of the heading it opens with, for `withoutTitle`. */
  heading: string | null;
  kind: "markdown";
  nodes: PreparedNode[];
  /** The nodes without that heading, where leaving it out renumbers notes. */
  rest?: PreparedNode[];
}

export type PreparedText =
  | PreparedMarkdown
  | { code: string; colors: CodeColors; kind: "code" };

const normalizeTitle = (text: string) =>
  text.replace(/\s+/gu, " ").trim().toLocaleLowerCase();

/** The nodes, less an opening heading that only repeats the title. */
export const withoutTitle = (
  { heading, nodes, rest }: PreparedMarkdown,
  title: string | null | undefined
): PreparedNode[] =>
  title &&
  heading !== null &&
  // A heading compared with the card's title, not a secret.
  // nosemgrep
  normalizeTitle(heading) === normalizeTitle(title)
    ? // The heading, and the line break after it.
      (rest ?? nodes.slice(2))
    : nodes;
