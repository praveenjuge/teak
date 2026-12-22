import { Effect } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import { idle } from "./idle";
import {
  loadedMarkdownTools,
  type MarkdownTools,
  markdownTools,
} from "./markdownLater";

/** The tools, loaded once the page is idle unless something asks sooner. */
const toolsAtom = Atom.make(
  Effect.suspend(() =>
    loadedMarkdownTools()
      ? markdownTools
      : Effect.andThen(idle(), markdownTools)
  )
).pipe(Atom.keepAlive);

/**
 * The Markdown tools for an Effect UI component's `reads`, or null until they
 * arrive. Select false where nothing would change (a tile with the server's
 * text), so their arrival doesn't draw it again.
 */
export const MarkdownReader = UiAtom.family(
  Atom.family((needed: boolean) =>
    Atom.make((get): MarkdownTools | null =>
      needed && typeof window !== "undefined"
        ? AsyncResult.getOrElse(get(toolsAtom), () => null)
        : null
    )
  ),
  { name: "MarkdownReader" }
);
