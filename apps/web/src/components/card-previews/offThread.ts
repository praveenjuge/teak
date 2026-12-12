import { lexMarkdown } from "@teak/shared/markdownTokens";
import { Effect, Fiber } from "effect";
import type { Token } from "marked";
import { useMemo, useState } from "react";
import { useScoped } from "@/lib/scoped";
import { type HighlightNode, highlightCode } from "./highlightCode";

/**
 * Long Markdown and long code are prepared in the text preview worker
 * (`lib/textPreviewWorker.ts`), so a large document never stalls the page:
 * lexing grows faster than the text (about 25 ms at 50 KB, 3 s at 1 MB).
 * Short text is prepared at once, as is everything where there are no
 * workers (the server render, tests). If the worker fails, the text is
 * prepared here after all.
 */

/** From how many characters text is prepared in the worker. */
export const OFF_THREAD_FROM = 32 * 1024;

const inWorker = (text: string) =>
  text.length >= OFF_THREAD_FROM &&
  typeof window !== "undefined" &&
  typeof Worker !== "undefined";

const worker = Effect.tryPromise(() => import("@/lib/textPreviewWorker"));

// The last few answers, so reopening a document shows it at once.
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

/**
 * `prepare(text)` at once for short text, else from `offThread(text)`, with
 * `undefined` until it answers.
 */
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
    // The answer is remembered even when the screen has moved on.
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

/** Markdown's tokens; `undefined` while a long document is lexed. */
export const useMarkdownTokens = (source: string | undefined) =>
  usePrepared(source, source, lexMarkdown, lexInWorker, lexed);

const noHighlight = (): HighlightNode[] | undefined => undefined;

/**
 * `code`'s highlighted tree, or `undefined` for a language Teak doesn't
 * highlight and while long code is highlighted.
 */
export const useHighlightedCode = (code: string, grammar?: string) => {
  const prepare = useMemo(
    () =>
      grammar ? (text: string) => highlightCode(grammar, text) : noHighlight,
    [grammar]
  );
  const offThread = useMemo(
    () =>
      grammar
        ? (text: string) =>
            Effect.flatMap(worker, ({ highlightCodeInWorker }) =>
              Effect.tryPromise(() => highlightCodeInWorker(grammar, text))
            )
        : () => Effect.succeed(undefined),
    [grammar]
  );
  return usePrepared(
    grammar ? `${grammar}\u0000${code}` : undefined,
    code,
    prepare,
    offThread,
    highlighted as ReturnType<typeof remembered<HighlightNode[] | undefined>>
  );
};
