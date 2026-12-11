import type { V1Result } from "@teak/api/operations";
import { useTranslations } from "@teak/i18n/react";
import {
  highlightLength,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import { Effect } from "effect";
import { useCallback, useMemo, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import {
  type AppStore,
  skipToken,
  useMutation,
  useQuery,
} from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import { fire } from "@/lib/scoped";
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
  /** Highlights the passage; true when it was saved. */
  create: (input: NewHighlight) => Effect.Effect<boolean>;
  highlights: CardHighlight[] | undefined;
  /** The card has `MAX_HIGHLIGHTS_PER_CARD` highlights and takes no more. */
  isFull: boolean;
  remove: (highlight: CardHighlight) => Effect.Effect<void>;
  updateNote: (highlight: CardHighlight, note: string) => Effect.Effect<void>;
}

const HIGHLIGHT_TOAST_ID = "card-highlight";

type HighlightList = V1Result<"listHighlights">;

/** Changes every cached highlight list that holds the highlight. */
const updateListsWith = (
  client: AppStore,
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

  const createHighlight = useMutation(createHighlightMutation).run;
  const updateHighlightNote = useMutation(updateNoteMutation).run;
  const removeHighlight = useMutation(removeHighlightMutation).run;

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
    (input: NewHighlight): Effect.Effect<boolean> => {
      if (!args) {
        return Effect.succeed(false);
      }
      if (highlightLength(input.quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
        toast.error(t("tooLong", { max: MAX_HIGHLIGHT_QUOTE_CHARS }), {
          id: HIGHLIGHT_TOAST_ID,
        });
        return Effect.succeed(false);
      }
      return pendingIds
        .track(
          optimisticHighlightId(input),
          createHighlight({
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
          })
        )
        .pipe(
          Effect.match({
            onFailure: (error) => {
              showProblem(error);
              return false;
            },
            onSuccess: (result) => {
              if (result.merged) {
                toast(t("merged"), { id: HIGHLIGHT_TOAST_ID });
              }
              return true;
            },
          })
        );
    },
    [args, createHighlight, pendingIds, showProblem, t]
  );

  const updateNote = useCallback(
    (highlight: CardHighlight, note: string): Effect.Effect<void> => {
      const next = note.trim();
      if (next === (highlight.note ?? "")) {
        return Effect.void;
      }
      return pendingIds.resolve(highlight.id).pipe(
        Effect.flatMap((highlightId) =>
          highlightId
            ? updateHighlightNote({
                params: { highlightId },
                body: { note: next ? next : null },
              }).pipe(
                Effect.catch((error) => Effect.sync(() => showProblem(error))),
                Effect.asVoid
              )
            : Effect.void
        )
      );
    },
    [pendingIds, showProblem, updateHighlightNote]
  );

  const remove = useCallback(
    (highlight: CardHighlight): Effect.Effect<void> =>
      pendingIds.resolve(highlight.id).pipe(
        Effect.flatMap((highlightId) =>
          highlightId
            ? removeHighlight({ params: { highlightId } }).pipe(
                Effect.match({
                  onFailure: showProblem,
                  onSuccess: () => {
                    const input = undoRemovalInput(highlight);
                    // Through `create`, so a note typed on the restored
                    // highlight while it saves waits for its real id too.
                    const undo = input ? () => fire(create(input)) : undefined;
                    toast(t("removed"), {
                      id: HIGHLIGHT_TOAST_ID,
                      ...(undo
                        ? { action: { label: tc("undo"), onClick: undo } }
                        : {}),
                    });
                  },
                })
              )
            : Effect.void
        )
      ),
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
