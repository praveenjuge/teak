import { prepareMarkdown } from "@teak/shared/text/preparedMarkdown";
import {
  type CodeColors,
  type CodeGrammar,
  grammarFor,
  type PreparedText,
  type PreparedView,
} from "@teak/shared/text/preparedText";
import { Effect } from "effect";

// The grammars run only when a text with code is first asked for, not when
// the Worker starts.
const colorer = Effect.promise(() => import("./codeColors")).pipe(
  Effect.map(
    ({ colorCode }) =>
      (grammar: CodeGrammar | null, code: string): CodeColors =>
        grammar && colorCode(grammar, code)
  )
);

/** A stored text, parsed and coloured for the apps to draw. */
export const prepareText = Effect.fnUntraced(function* (
  text: string,
  view: PreparedView
): Effect.fn.Return<PreparedText> {
  if (view.kind === "article") {
    return prepareMarkdown(text);
  }
  const color = yield* colorer;
  return view.kind === "code"
    ? { code: text, colors: color(view.grammar, text), kind: "code" }
    : prepareMarkdown(text, (language, code) =>
        color(grammarFor(language), code)
      );
});
