import * as Component from "effect/ui/Component";
import { ChangeArchived, RevisitDeck } from "./RevisitDeck";

/** The deck as a library page shows it. Its code loads as it first opens. */
export const LibraryRevisit = RevisitDeck.pipe(
  Component.provide(ChangeArchived.layer)
);
