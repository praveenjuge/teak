import { cutText } from "@teak/shared/text/cutText";
import type { CardTileText } from "@teak/shared/cards/cardTileText";
import { Effect } from "effect";
import type { ClientCard } from "./cardTypes";

/**
 * The Markdown tools, loaded once the page is idle so the parser stays out of
 * the first load. Until then the grid draws a card without the server's tile
 * text from a rough reading (`roughTileText`), and the composer waits for them
 * before it saves.
 */
export type MarkdownTools = typeof import("./markdownTools");

let tools: MarkdownTools | null = null;

/** The tools, loading them if they haven't arrived. */
export const markdownTools: Effect.Effect<MarkdownTools> = Effect.suspend(() =>
  tools
    ? Effect.succeed(tools)
    : Effect.tryPromise(() => import("./markdownTools")).pipe(
        Effect.retry({ times: 2 }),
        Effect.orDie,
        Effect.tap((loaded) =>
          Effect.sync(() => {
            tools = loaded;
          })
        )
      )
);

/** The tools if they have arrived, else null. */
export const loadedMarkdownTools = (): MarkdownTools | null => tools;

const tileTexts = new WeakMap<ClientCard, ClientCard>();

/**
 * Gives cards from the browser's own copy the words their tiles show, as the
 * server sends them. Without, their tiles would show a rough reading for a
 * moment, in another height.
 */
export const tileTextWriter: Effect.Effect<
  (cards: readonly ClientCard[]) => ClientCard[]
> = markdownTools.pipe(
  Effect.timeout("2 seconds"),
  Effect.map(
    ({ cardTileText }) =>
      (cards: readonly ClientCard[]) =>
        cards.map((card) => {
          if (card.tileText) {
            return card;
          }
          let read = tileTexts.get(card);
          if (!read) {
            const tileText = cardTileText(card);
            read = tileText ? { ...card, tileText } : card;
            tileTexts.set(card, read);
          }
          return read;
        })
  ),
  // Offline, say: the tiles read them once the tools arrive.
  Effect.catchCause(() =>
    Effect.succeed((cards: readonly ClientCard[]) => [...cards])
  )
);

const MAX_ROUGH_LENGTH = 500;
const ENTITY = /&(lt|gt|amp|quot|#39|nbsp);/g;
const ENTITIES: Record<string, string> = {
  "#39": "'",
  amp: "&",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

/**
 * Markdown as one line of plain text, read roughly without the parser:
 * markers, link targets and tags dropped. Only a stand-in for the moment
 * before the tools arrive.
 */
export const roughPlainText = (markdown?: string | null): string =>
  cutText(
    (markdown ?? "")
      .slice(0, MAX_ROUGH_LENGTH * 4)
      .replace(/^\s*(?:`{3,}|~{3,}).*$/gm, "")
      .replace(
        /^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm,
        ""
      )
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]*>/g, " ")
      .replace(/[*_~`|]+/g, "")
      .replace(ENTITY, (entity, name: string) => ENTITIES[name] ?? entity)
      .replace(/\s+/g, " ")
      .trim(),
    MAX_ROUGH_LENGTH
  ).trimEnd();

/** `cardTileText` read roughly, for the moment before the tools arrive. */
export const roughTileText = (card: {
  content?: string | null;
  type?: string;
}): CardTileText => {
  const source = (card.content ?? "").trim();
  const title = roughPlainText(source.split("\n", 1)[0]);
  if (card.type !== "text") {
    return { body: roughPlainText(source), title };
  }
  const breakAt = source.indexOf("\n");
  return breakAt === -1
    ? { body: roughPlainText(source), title }
    : {
        body: roughPlainText(source.slice(breakAt)),
        heading: title,
        title,
      };
};
