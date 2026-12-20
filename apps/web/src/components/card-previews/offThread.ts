import { lexMarkdown } from "@teak/shared/markdownTokens";
import { Effect, Fiber } from "effect";
import type { Token } from "marked";
import { useMemo, useState } from "react";
import { useScoped } from "@/lib/scoped";
import type { HighlightNode } from "./highlightCode";

/**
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

const inWorker = (text: string) =>
  text.length >= OFF_THREAD_FROM &&
  typeof window !== "undefined" &&
  typeof Worker !== "undefined";

const worker = Effect.tryPromise(() => import("@/lib/textPreviewWorker"));

const MAX_REMEMBERED = 4;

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

const usePrepared = <A>(
  key: string | undefined,
  text: string | undefined,
  prepare: (text: string) => A,
  offThread: (text: string) => Effect.Effect<A, unknown>,
  cache: ReturnType<typeof remembered<A>>
): A | undefined => {
  const offThreadKey =
    key !== undefined && text !== undefined && inWorker(text) ? key : undefined;
  const now = useMemo(
    () =>
      text === undefined || offThreadKey !== undefined
        ? undefined
        : prepare(text),
    [text, offThreadKey, prepare]
  );
  const [answer, setAnswer] = useState<{ key: string; value: A } | null>(null);

  useScoped(() => {
    if (
      offThreadKey === undefined ||
      text === undefined ||
      cache.get(offThreadKey) !== undefined
    ) {
      return Effect.void;
    }
    const prepared = offThread(text).pipe(
      Effect.catch(() => Effect.sync(() => prepare(text))),
      Effect.tap((value) => Effect.sync(() => cache.set(offThreadKey, value)))
    );
    return prepared.pipe(
      Effect.forkDetach,
      Effect.flatMap(Fiber.join),
      Effect.flatMap((value) =>
        Effect.sync(() => setAnswer({ key: offThreadKey, value }))
      ),
      Effect.forkScoped
    );
  }, [offThreadKey, text, offThread, prepare, cache]);

  if (offThreadKey === undefined) {
    return now;
  }
  const known = cache.get(offThreadKey);
  if (known !== undefined || answer === null) {
    return known;
  }
  return answer.key === offThreadKey ? answer.value : undefined;
};

const lexInWorker = (source: string) =>
  Effect.flatMap(worker, ({ lexMarkdownInWorker }) =>
    Effect.tryPromise(() => lexMarkdownInWorker(source))
  );

export const useMarkdownTokens = (source: string | undefined) =>
  usePrepared(source, source, lexMarkdown, lexInWorker, lexed);

const hasWorker = () =>
  typeof window !== "undefined" && typeof Worker !== "undefined";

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

/**
 * `code`'s highlighted tree, or `undefined` for a language Teak doesn't
 * highlight and until the colours arrive.
 */
export const useHighlightedCode = (
  code: string,
  grammar?: string
): HighlightNode[] | undefined => {
  const key = grammar === undefined ? undefined : `${grammar}\u0000${code}`;
  const [answer, setAnswer] = useState<{
    key: string;
    value: HighlightNode[];
  } | null>(null);

  useScoped(() => {
    if (
      key === undefined ||
      grammar === undefined ||
      highlighted.get(key) !== undefined
    ) {
      return Effect.void;
    }
    return highlightLater(grammar, code).pipe(
      Effect.tap((value) => Effect.sync(() => highlighted.set(key, value))),
      Effect.forkDetach,
      Effect.flatMap(Fiber.join),
      Effect.flatMap((value) => Effect.sync(() => setAnswer({ key, value }))),
      Effect.ignore,
      Effect.forkScoped
    );
  }, [key, code, grammar]);

  if (key === undefined) {
    return undefined;
  }
  return answer?.key === key ? answer.value : highlighted.get(key);
};
