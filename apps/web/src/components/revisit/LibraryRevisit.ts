import { Layer } from "effect";
import * as Component from "effect/ui/Component";
import { ChangeArchived, RevisitDeck, TellKept } from "./RevisitDeck";

/** The deck as a library page shows it. Its code loads as it first opens. */
export const LibraryRevisit = RevisitDeck.pipe(
  Component.provide(Layer.merge(ChangeArchived.layer, TellKept.layer))
);
