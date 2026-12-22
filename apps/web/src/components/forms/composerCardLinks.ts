import { parseCardLinkIds } from "@teak/shared/cardLinks";
import { Effect, Option } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import type {
  CardLinkOptions,
  CardLinkTarget,
} from "@/components/text-editor/types";
import { appCall } from "@/lib/appApi";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom } from "@/lib/appStore/ui";
import { cardQueries } from "@/lib/queries/cards";
import { draftAtom } from "./composerState";

const search = (q: string) =>
  Effect.map(
    appCall("listCardLinkSuggestions", { query: { q } }),
    ({ items }) => items
  );

const linkedIds = Atom.map(draftAtom, (draft) =>
  parseCardLinkIds(draft).join(",")
);
const targetsOf = Atom.family((ids: string) =>
  queryAtom(cardQueries.linkTargets({ cardIds: ids.split(",") }))
);

/** The cards the draft links to, by id. */
const targetsAtom = Atom.readable(
  (get): ReadonlyMap<string, CardLinkTarget> | undefined => {
    const ids = get(linkedIds);
    if (!ids) {
      return;
    }
    const found = dataOf(get(targetsOf(ids)));
    // While a changed id list loads, the last answer stands, so a missing
    // card's pill doesn't flash its stored title.
    return Array.isArray(found)
      ? new Map(found.map((target: CardLinkTarget) => [target.id, target]))
      : Option.getOrUndefined(
          get.self<ReadonlyMap<string, CardLinkTarget> | undefined>()
        );
  }
);

/** The composer's `[[` search and its pills' titles. */
export const DraftLinks = UiAtom.share(
  Atom.map(
    targetsAtom,
    (targets): CardLinkOptions => ({
      // The editor reports the card to open; this says that it may.
      onOpenCard: () => undefined,
      search,
      targets,
    })
  ),
  { name: "DraftLinks" }
);
