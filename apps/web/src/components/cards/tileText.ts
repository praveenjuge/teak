import type { CardTileText } from "@teak/shared/cardTileText";
import { useMemo } from "react";
import { roughTileText, useMarkdownTools } from "@/lib/markdownLater";
import type { CardWithUrls } from "./types";

/**
 * A word tile's text: the server's (grid pages carry it), else worked out
 * with the Markdown tools once they've loaded, else a rough reading.
 */
export function useTileText(
  card: Pick<CardWithUrls, "content" | "tileText" | "type">
): CardTileText {
  const { content, tileText, type } = card;
  const tools = useMarkdownTools(!tileText);
  return useMemo(() => {
    if (tileText) {
      return tileText;
    }
    return tools
      ? (tools.cardTileText({ content, type }) ?? {})
      : roughTileText({ content, type });
  }, [content, tileText, tools, type]);
}
