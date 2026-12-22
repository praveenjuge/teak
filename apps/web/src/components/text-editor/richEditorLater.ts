import { Effect } from "effect";
import { onlineRetry } from "@/lib/onlineRetry";

/**
 * The rich editor (`richEditor.ts`), loaded on its own so Tiptap stays out of
 * the first load. A plain textarea stands in for it until it arrives.
 */
type RichEditorCode = typeof import("./richEditor");

let code: RichEditorCode | null = null;

const load = Effect.suspend(() =>
  code
    ? Effect.succeed(code)
    : Effect.tryPromise(() => import("./richEditor")).pipe(
        Effect.tap((loaded) =>
          Effect.sync(() => {
            code = loaded;
          })
        )
      )
);

/** The editor's code, tried again until it arrives. */
export const richEditor: Effect.Effect<RichEditorCode> = load.pipe(
  Effect.retry(onlineRetry),
  Effect.orDie
);

/** The editor's code if it has arrived, else null. */
export const loadedRichEditor = (): RichEditorCode | null => code;

/** Loads the editor ahead of its first use; a failed load can be repeated. */
export const preloadMarkdownTextEditor = (): Promise<unknown> =>
  Effect.runPromise(load);
