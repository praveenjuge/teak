import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import {
  loadedMarkdownTools,
  type MarkdownTools,
  onMarkdownTools,
} from "./markdownLater";

/**
 * The Markdown tools for an Effect UI component's `reads`, or null until they
 * arrive. Select false where nothing would change (a tile with the server's
 * text), so their arrival doesn't draw it again.
 */
export const MarkdownReader = UiAtom.family(
  Atom.family((needed: boolean) =>
    Atom.readable<MarkdownTools | null>((get) => {
      if (!needed || typeof window === "undefined") {
        return null;
      }
      get.addFinalizer(
        onMarkdownTools(() => get.setSelf(loadedMarkdownTools()))
      );
      return loadedMarkdownTools();
    })
  ),
  { name: "MarkdownReader" }
);
