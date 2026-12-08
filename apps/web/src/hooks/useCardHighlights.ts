import {
  type QueryClient,
  skipToken,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import {
  highlightLength,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import type { V1Result } from "@teak/shared/publicApiOperations";
import { useCallback, useMemo, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import { cardQueries } from "@/lib/queries/cards";
import {
  type CardHighlight,
  createPendingHighlightIds,
  highlightProblem,
  type NewHighlight,
  optimisticHighlightId,
  undoRemovalInput,
  withNewHighlight,
} from "./cardHighlights";

export type { CardHighlight, NewHighlight } from "./cardHighlights";

export interface CardHighlightsControl {
  /** Highlights the passage; resolves true when it was saved. */
  create: (input: NewHighlight) => Promise<boolean>;
  highlights: CardHighlight[] | undefined;
  /** The card has `MAX_HIGHLIGHTS_PER_CARD` highlights and takes no more. */
  isFull: boolean;
  remove: (highlight: CardHighlight) => Promise<void>;
  updateNote: (highlight: CardHighlight, note: string) => Promise<void>;
}

const HIGHLIGHT_TOAST_ID = "card-highlight";

type HighlightList = V1Result<"listHighlights">;

/** Changes every cached highlight list that holds the highlight. */
const updateListsWith = (
  client: QueryClient,
  highlightId: string,
  update: (list: CardHighlight[]) => CardHighlight[]
) => {
  for (const [queryKey, answer] of client.getQueriesData<HighlightList>({
    queryKey: [APP_QUERY_ROOT, "listHighlights"],
  })) {
    if (answer?.items.some((row) => row.id === highlightId)) {
      client.setQueryData(queryKey, { ...answer, items: update(answer.items) });
    }
  }
};

const createHighlightMutation = v1Mutation("createHighlight", {
  optimistic: (client, { body, params }) => {
    const { queryKey } = cardQueries.highlights({ cardId: params.cardId });
    const { articleKey, end, start } = body;
    if (articleKey === undefined || end === undefined || start === undefined) {
      return;
    }
    client.setQueryData(queryKey, (answer) =>
      answer
        ? {
            ...answer,
            items: withNewHighlight(
              answer.items,
              {
                ...body,
                articleKey,
                end,
                start,
              },
              {
                cardId: params.cardId,
                id: optimisticHighlightId({ end, start }),
                now: Date.now(),
              }
            ).list,
          }
        : answer
    );
  },
});

const updateNoteMutation = v1Mutation("updateHighlight", {
  optimistic: (client, { body, params }) =>
    updateListsWith(client, params.highlightId, (list) =>
      list.map((row) =>
        row.id === params.highlightId
          ? { ...row, note: body.note?.trim() || null }
          : row
      )
    ),
});

const removeHighlightMutation = v1Mutation("deleteHighlight", {
  optimistic: (client, { params }) =>
    updateListsWith(client, params.highlightId, (list) =>
      list.filter((row) => row.id !== params.highlightId)
    ),
});

export function useCardHighlights(
  cardId: string | null | undefined,
  enabled: boolean
): CardHighlightsControl {
  const t = useTranslations("cardPreviews.highlights");
  const tc = useTranslations("common");
  const args = useMemo(() => (cardId ? { cardId } : null), [cardId]);
  const { data: highlights } = useQuery(
    cardQueries.highlights(enabled && args ? args : skipToken)
  );
  const [pendingIds] = useState(createPendingHighlightIds);

  const createHighlight = useMutation(createHighlightMutation).mutateAsync;
  const updateHighlightNote = useMutation(updateNoteMutation).mutateAsync;
  const removeHighlight = useMutation(removeHighlightMutation).mutateAsync;

  const showProblem = useCallback(
    (error: unknown) => {
      const problem = highlightProblem(error);
      const message = {
        failed: t("saveFailed"),
        limit: t("limitReached", { max: MAX_HIGHLIGHTS_PER_CARD }),
        noArticle: t("saveFailed"),
        rateLimited: t("rateLimited"),
        tooLong: t("tooLong", { max: MAX_HIGHLIGHT_QUOTE_CHARS }),
      }[problem];
      toast.error(message, { id: HIGHLIGHT_TOAST_ID });
    },
    [t]
  );

  const create = useCallback(
    async (input: NewHighlight): Promise<boolean> => {
      if (!args) {
        return false;
      }
      if (highlightLength(input.quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
        toast.error(t("tooLong", { max: MAX_HIGHLIGHT_QUOTE_CHARS }), {
          id: HIGHLIGHT_TOAST_ID,
        });
        return false;
      }
      try {
        const tempId = optimisticHighlightId(input);
        const saving = createHighlight({
          params: { cardId: args.cardId },
          body: {
            articleKey: input.articleKey,
            quote: input.quote,
            start: input.start,
            end: input.end,
            ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
            ...(input.suffix === undefined ? {} : { suffix: input.suffix }),
            ...(input.note ? { note: input.note } : {}),
          },
        });
        pendingIds.track(tempId, saving);
        const result = await saving;
        if (result.merged) {
          toast(t("merged"), { id: HIGHLIGHT_TOAST_ID });
        }
        return true;
      } catch (error) {
        showProblem(error);
        return false;
      }
    },
    [args, createHighlight, pendingIds, showProblem, t]
  );

  const updateNote = useCallback(
    async (highlight: CardHighlight, note: string) => {
      const next = note.trim();
      if (next === (highlight.note ?? "")) {
        return;
      }
      const highlightId = await pendingIds.resolve(highlight.id);
      if (!highlightId) {
        return;
      }
      try {
        await updateHighlightNote({
          params: { highlightId },
          body: { note: next ? next : null },
        });
      } catch (error) {
        showProblem(error);
      }
    },
    [pendingIds, showProblem, updateHighlightNote]
  );

  const remove = useCallback(
    async (highlight: CardHighlight) => {
      const highlightId = await pendingIds.resolve(highlight.id);
      if (!highlightId) {
        return;
      }
      try {
        await removeHighlight({ params: { highlightId } });
      } catch (error) {
        showProblem(error);
        return;
      }
      const input = undoRemovalInput(highlight);
      // Through `create`, so a note typed on the restored highlight while it
      // saves waits for its real id too.
      const undo = input
        ? () => {
            create(input);
          }
        : undefined;
      toast(t("removed"), {
        id: HIGHLIGHT_TOAST_ID,
        ...(undo ? { action: { label: tc("undo"), onClick: undo } } : {}),
      });
    },
    [create, pendingIds, removeHighlight, showProblem, t, tc]
  );

  return useMemo(
    () => ({
      create,
      highlights,
      isFull: (highlights?.length ?? 0) >= MAX_HIGHLIGHTS_PER_CARD,
      remove,
      updateNote,
    }),
    [create, highlights, remove, updateNote]
  );
}
