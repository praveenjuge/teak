import { useTranslations } from "@teak/i18n/react";
import { Highlighter, MessageSquareText } from "vadivam-react";
import type { ClientCard } from "@/lib/cardTypes";

type Match = NonNullable<ClientCard["highlightMatch"]>;

/**
 * The highlight a keyword search matched, between a link card's picture and
 * its footer, with the matched word marked as the reader marks highlights.
 */
export function HighlightMatch({ match }: { match: Match }) {
  const t = useTranslations("cards.highlightMatch");
  const Icon = match.field === "note" ? MessageSquareText : Highlighter;
  const { matchEnd, matchStart, text } = match;
  return (
    <div
      aria-label={t(match.field)}
      className="border-border/80 text-muted-foreground flex gap-1.5 border-t px-3 py-2 text-xs leading-snug"
      data-highlight-match=""
      role="note"
    >
      <Icon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
      <p className="text-foreground/80 line-clamp-2 min-w-0" dir="auto">
        {text.slice(0, matchStart)}
        <mark className="text-foreground rounded-[2px] bg-(--highlight) px-px">
          {text.slice(matchStart, matchEnd)}
        </mark>
        {text.slice(matchEnd)}
      </p>
    </div>
  );
}
