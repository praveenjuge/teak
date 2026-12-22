import type { V1Result } from "@teak/api/operations";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import type { CardLinkTarget } from "@/components/text-editor/types";
import { runV1, v1 } from "@/lib/appApi";
import { dataOf, skipToken } from "@/lib/appStore/store";
import { queryAtom, shareQueries } from "@/lib/appStore/ui";
import type { CardHighlight } from "@/lib/cardHighlights";
import type { ClientCard } from "@/lib/cardTypes";
import { cardQueries } from "@/lib/queries/cards";
import type { CardBacklinks } from "./CardPanel";

interface CardDetails {
  readonly backlinks?: CardBacklinks;
  /** Null once the server says there is no such card. */
  readonly card?: ClientCard | null;
  readonly highlights?: readonly CardHighlight[];
}

const cardAtom = Atom.family((id: string) =>
  queryAtom(cardQueries.byUrlId({ id }))
);
const backlinksAtom = Atom.family((cardId: string) =>
  queryAtom(cardQueries.backlinks({ cardId }))
);
const highlightsAtom = Atom.family((cardId: string) =>
  queryAtom(cardQueries.highlights({ cardId }))
);

const mayHaveHighlights = ({ article, highlightCount, type }: ClientCard) =>
  type === "link" && ((highlightCount ?? 0) > 0 || Boolean(article));

/** What the server knows about the open card, by the id in the address. */
export const OpenCardDetails = UiAtom.family(
  Atom.family((id: string) =>
    Atom.make((get): CardDetails => {
      const card = id ? dataOf(get(cardAtom(id))) : undefined;
      return card
        ? {
            backlinks: dataOf(get(backlinksAtom(card.id))),
            card,
            highlights: mayHaveHighlights(card)
              ? dataOf(get(highlightsAtom(card.id)))
              : undefined,
          }
        : { card };
    })
  ),
  { name: "OpenCardDetails" }
);

/** The cards a note links to, for their ids joined with commas. */
export const LinkedCards = shareQueries("LinkedCards", (ids: string) =>
  cardQueries.linkTargets(ids ? { cardIds: ids.split(",") } : skipToken)
);

export const linkTargets = (
  found: unknown
): ReadonlyMap<string, CardLinkTarget> | undefined =>
  Array.isArray(found)
    ? new Map(found.map((target: CardLinkTarget) => [target.id, target]))
    : undefined;

type Suggestions = V1Result<"listCardLinkSuggestions">["items"];

/** Finds cards to link to from the card `exclude`. */
export const searchLinkedCards =
  (exclude: string) =>
  (q: string): Promise<Suggestions> =>
    runV1(
      Effect.map(
        v1("listCardLinkSuggestions", { query: { exclude, q } }),
        ({ items }) => items
      )
    );
