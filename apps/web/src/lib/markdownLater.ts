import type { CardTileText } from "@teak/shared/cardTileText";
import { Effect } from "effect";
import { useSyncExternalStore } from "react";
import { whenIdle } from "@/lib/lazyWithPreload";
import { fire } from "@/lib/scoped";

/**
 * The Markdown tools (`markdownTools.ts`), loaded on their own once the page
 * is idle so the parser stays out of the first load. Until they arrive the
 * grid draws a card that came without the server's tile text from a rough
 * reading of its Markdown (`roughTileText`), and the composer waits for them
 * before it saves.
 */
export type MarkdownTools = typeof import("./markdownTools");

let tools: MarkdownTools | null = null;
const listeners = new Set<() => void>();

/** The tools, loading them if they haven't arrived. */
export const markdownTools: Effect.Effect<MarkdownTools> = Effect.suspend(() =>
  tools
    ? Effect.succeed(tools)
    : Effect.tryPromise(() => import("./markdownTools")).pipe(
        Effect.retry({ times: 2 }),
        Effect.orDie,
        Effect.tap((loaded) =>
          Effect.sync(() => {
            if (!tools) {
              tools = loaded;
              for (const listener of listeners) {
                listener();
              }
            }
          })
        )
      )
);

/** The tools if they have arrived, else null. */
export const loadedMarkdownTools = (): MarkdownTools | null => tools;

let warming = false;

/** Loads the tools once the page is idle (in the browser only). */
export const warmMarkdownTools = (): void => {
  if (warming || typeof window === "undefined") {
    return;
  }
  warming = true;
  whenIdle(() => fire(markdownTools));
};

/** Loads the tools once the page is idle, and calls `listener` when they arrive. */
export const onMarkdownTools = (listener: () => void) => {
  listeners.add(listener);
  warmMarkdownTools();
  return () => {
    listeners.delete(listener);
  };
};

const stayNull = () => null;
const ignore = () => () => undefined;

/**
 * The tools once they've arrived. The server render and hydration always
 * see null, so the first paint is the same on both. Pass `needed: false`
 * where nothing would change (a tile with the server's text): the tools'
 * arrival re-renders every subscriber at once, outside any transition, so
 * a part of the page still waiting on a lazy chunk would show its fallback.
 */
export const useMarkdownTools = (needed = true): MarkdownTools | null =>
  useSyncExternalStore(
    needed ? onMarkdownTools : ignore,
    needed ? loadedMarkdownTools : stayNull,
    stayNull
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
    .trim()
    .slice(0, MAX_ROUGH_LENGTH)
    .trimEnd();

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
