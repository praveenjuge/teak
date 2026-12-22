import { Effect } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import { OpenedCard } from "./cardSchema";
import { openCardLink } from "./openCardLink";

/** Opens the page a link was saved from, or its archived copy once dead. */
export const OpenOriginal = Command.make(
  "OpenOriginal",
  { args: { card: OpenedCard } },
  ({ card }) =>
    Effect.sync(() => {
      openCardLink(card);
      return Component.noop;
    })
);
