import { lexMarkdown } from "@teak/shared/markdownTokens";
import { Effect, Fiber, Schema } from "effect";
import * as Command from "effect/ui/Command";
import type { Token } from "marked";
import {
  cachedFileTextPreview,
  requestFileTextPreview,
} from "./fileTextPreviewCache";
import type { HighlightNode } from "./highlightCode";

/**
 * A file's or an article's text, loaded and made ready to show.
 *
 * Long Markdown is lexed in the text preview worker
 * (`lib/textPreviewWorker.ts`), so a large document never stalls the page:
 * lexing grows faster than the text (about 25 ms at 50 KB, 3 s at 1 MB).
 * Short Markdown is lexed at once, as is everything where there are no
 * workers (the server render, tests). If the worker fails, the text is
 * lexed here after all.
 *
 * Code of any length is highlighted in the worker, which already holds the
 * highlight.js grammars, so the card modal doesn't carry a second copy
 * (about 50 KB gz). Code shows plain until its colours arrive, and the
 * server renders it plain too.
 */

export const OFF_THREAD_FROM = 32 * 1024;
const MAX_REMEMBERED = 4;

const hasWorker = () =>
  typeof window !== "undefined" && typeof Worker !== "undefined";

const worker = Effect.tryPromise(() => import("@/lib/textPreviewWorker"));

const remembered = <A>() => {
  const answers = new Map<string, A>();
  return {
    get: (key: string) => answers.get(key),
    set: (key: string, answer: A) => {
      answers.delete(key);
      answers.set(key, answer);
      if (answers.size > MAX_REMEMBERED) {
        const oldest = answers.keys().next().value;
        if (oldest !== undefined) {
          answers.delete(oldest);
        }
      }
    },
  };
};

const lexed = remembered<Token[]>();
const highlighted = remembered<HighlightNode[]>();

/** Carries on when the view that asked is gone, so the answer is remembered. */
const outliving = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.forkDetach, Effect.flatMap(Fiber.join));

/** The Markdown's tokens if they are at hand, or `undefined` for `lexLater`. */
export const tokensNow = (source: string): Token[] | undefined =>
  source.length >= OFF_THREAD_FROM && hasWorker()
    ? lexed.get(source)
    : lexMarkdown(source);

const lexLater = (source: string): Effect.Effect<Token[]> =>
  Effect.flatMap(worker, ({ lexMarkdownInWorker }) =>
    Effect.tryPromise(() => lexMarkdownInWorker(source))
  ).pipe(
    Effect.catch(() => Effect.sync(() => lexMarkdown(source))),
    Effect.tap((tokens) => Effect.sync(() => lexed.set(source, tokens))),
    outliving
  );

const Tokens = Schema.declare<Token[]>((value): value is Token[] =>
  Array.isArray(value)
);

export const PreviewText = Schema.Union([
  Schema.TaggedStruct("Loading", {}),
  Schema.TaggedStruct("Failed", {}),
  Schema.TaggedStruct("Source", { text: Schema.String }),
  Schema.TaggedStruct("Markdown", { tokens: Tokens }),
]);
export type PreviewText = typeof PreviewText.Type;

export const loadingText: PreviewText = { _tag: "Loading" };

/** The text already in memory, or `Loading`: then run `LoadPreviewText`. */
export const previewTextNow = (
  cacheKey: string,
  markdown: boolean
): PreviewText => {
  const text = cachedFileTextPreview(cacheKey);
  if (text === undefined) {
    return loadingText;
  }
  if (!markdown) {
    return { _tag: "Source", text };
  }
  const tokens = tokensNow(text);
  return tokens ? { _tag: "Markdown", tokens } : loadingText;
};

/** What `LoadPreviewText` found. The key says which text it answers for. */
export const LoadedText = Schema.TaggedStruct("LoadedText", {
  cacheKey: Schema.String,
  text: PreviewText,
});

export const LoadPreviewText = Command.make(
  "LoadPreviewText",
  {
    args: {
      cacheKey: Schema.String,
      fileUrl: Schema.String,
      markdown: Schema.Boolean,
      maxBytes: Schema.UndefinedOr(Schema.Number),
    },
  },
  ({ cacheKey, fileUrl, markdown, maxBytes }) =>
    requestFileTextPreview({ cacheKey, fileUrl, maxBytes }).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap((source): Effect.Effect<PreviewText> => {
        if (source === null) {
          return Effect.succeed({ _tag: "Failed" });
        }
        if (!markdown) {
          return Effect.succeed({ _tag: "Source", text: source });
        }
        const now = tokensNow(source);
        return Effect.map(
          now ? Effect.succeed(now) : lexLater(source),
          (tokens) => ({ _tag: "Markdown", tokens })
        );
      }),
      Effect.map((text) => LoadedText.make({ cacheKey, text }))
    )
);

/** Highlights on this thread, loading the grammars on first use. */
const highlightHere = (grammar: string, code: string) =>
  Effect.tryPromise(() => import("./highlightCode")).pipe(
    Effect.map(({ highlightCode }) => highlightCode(grammar, code))
  );

const highlightLater = (grammar: string, code: string) =>
  hasWorker()
    ? Effect.flatMap(worker, ({ highlightCodeInWorker }) =>
        Effect.tryPromise(() => highlightCodeInWorker(grammar, code))
      ).pipe(Effect.catch(() => highlightHere(grammar, code)))
    : highlightHere(grammar, code);

export const HighlightNodes = Schema.declare<readonly HighlightNode[]>(
  Array.isArray
);

const codeKey = (grammar: string, code: string) => `${grammar}\u0000${code}`;

export const highlightedNow = (grammar: string, code: string) =>
  highlighted.get(codeKey(grammar, code));

export const Highlighted = Schema.TaggedStruct("Highlighted", {
  code: Schema.String,
  grammar: Schema.String,
  nodes: Schema.NullOr(HighlightNodes),
});

/** Code's coloured tree, or `null` when it can't be coloured. */
export const HighlightCode = Command.make(
  "HighlightCode",
  { args: { code: Schema.String, grammar: Schema.String } },
  ({ code, grammar }) =>
    highlightLater(grammar, code).pipe(
      Effect.tap((nodes) =>
        Effect.sync(() => highlighted.set(codeKey(grammar, code), nodes))
      ),
      outliving,
      Effect.orElseSucceed(() => null),
      Effect.map((nodes) => Highlighted.make({ code, grammar, nodes }))
    )
);
