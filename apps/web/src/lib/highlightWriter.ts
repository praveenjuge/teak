import type { V1Result } from "@teak/api/operations";
import {
  highlightLength,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import { Context, Effect, Layer } from "effect";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import type { AppStore } from "./appStore";
import { detached, StoreService, writeTo } from "./appStore/ui";
import {
  type CardHighlight,
  createPendingHighlightIds,
  highlightProblem,
  type NewHighlight,
  optimisticHighlightId,
  undoRemovalInput,
  withNewHighlight,
} from "./cardHighlights";
import { currentTranslations, type Translations } from "./i18n";
import { cardQueries } from "./queries/cards";
import { fire } from "./scoped";

const HIGHLIGHT_TOAST_ID = "card-highlight";

type HighlightList = V1Result<"listHighlights">;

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
                now: client.now(),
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

/** Saves highlights and their notes, and says what went wrong or was undone. */
const makeHighlightWriter = (store: AppStore, words: () => Translations) => {
  const pendingIds = createPendingHighlightIds();
  const createHighlight = writeTo(store, createHighlightMutation);
  const updateHighlightNote = writeTo(store, updateNoteMutation);
  const removeHighlight = writeTo(store, removeHighlightMutation);
  const t = () => words().t("cardPreviews.highlights");

  const showProblem = (error: unknown) => {
    const message = {
      failed: t()("saveFailed"),
      limit: t()("limitReached", { max: MAX_HIGHLIGHTS_PER_CARD }),
      noArticle: t()("saveFailed"),
      rateLimited: t()("rateLimited"),
      tooLong: t()("tooLong", { max: MAX_HIGHLIGHT_QUOTE_CHARS }),
    }[highlightProblem(error)];
    toast.error(message, { id: HIGHLIGHT_TOAST_ID });
  };

  const create = (
    cardId: string,
    { articleKey, end, note, prefix, quote, start, suffix }: NewHighlight
  ): Effect.Effect<void> => {
    if (highlightLength(quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
      return Effect.sync(() => {
        toast.error(t()("tooLong", { max: MAX_HIGHLIGHT_QUOTE_CHARS }), {
          id: HIGHLIGHT_TOAST_ID,
        });
      });
    }
    return pendingIds
      .track(
        optimisticHighlightId({ end, start }),
        createHighlight({
          params: { cardId },
          body: {
            articleKey,
            quote,
            start,
            end,
            ...(prefix === undefined ? {} : { prefix }),
            ...(suffix === undefined ? {} : { suffix }),
            ...(note ? { note } : {}),
          },
        })
      )
      .pipe(
        Effect.match({
          onFailure: showProblem,
          onSuccess: (result) => {
            if (result.merged) {
              toast(t()("merged"), { id: HIGHLIGHT_TOAST_ID });
            }
          },
        }),
        detached
      );
  };

  const updateNote = (
    highlight: CardHighlight,
    note: string
  ): Effect.Effect<void> => {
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
            })
          : Effect.void
      ),
      Effect.match({ onFailure: showProblem, onSuccess: () => undefined }),
      detached
    );
  };

  const remove = (highlight: CardHighlight): Effect.Effect<void> =>
    pendingIds.resolve(highlight.id).pipe(
      Effect.flatMap((highlightId) =>
        highlightId
          ? Effect.map(removeHighlight({ params: { highlightId } }), () => {
              const input = undoRemovalInput(highlight);
              toast(t()("removed"), {
                id: HIGHLIGHT_TOAST_ID,
                ...(input
                  ? {
                      action: {
                        label: words().t("common")("undo"),
                        onClick: () => fire(create(highlight.cardId, input)),
                      },
                    }
                  : {}),
              });
            })
          : Effect.void
      ),
      Effect.match({ onFailure: showProblem, onSuccess: () => undefined }),
      detached
    );

  return { create, remove, updateNote };
};

export class HighlightWriter extends Context.Service<
  HighlightWriter,
  ReturnType<typeof makeHighlightWriter>
>()("@teak/web/HighlightWriter") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      return makeHighlightWriter(
        yield* StoreService,
        yield* currentTranslations
      );
    })
  );
}
