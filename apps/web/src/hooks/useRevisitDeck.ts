import { SEARCH_MAX_OFFSET, SEARCH_MAX_PAGE_SIZE } from "@teak/shared";
import { captureEvent } from "@teak/shared/analytics";
import { Effect, Fiber } from "effect";
import { useCallback, useMemo, useRef, useState } from "react";
import { appCall } from "@/lib/appApi";
import type { ClientCard } from "@/lib/cardTypes";
import { useScoped } from "@/lib/scoped";
import type { CardWithUrls } from "../components/cards/types";
import type { CardsSearchQueryArgs } from "../lib/cardsSearchState";
import { libraryQuery } from "../lib/librarySearch";

export type RevisitCard = CardWithUrls & Pick<ClientCard, "createdAt">;

export const REVISIT_DECK_SIZE = 20;

export const REVISIT_WALK_LIMIT = SEARCH_MAX_OFFSET;

export const REVISIT_MAX_REQUESTS = 60;

export interface RevisitPage {
  continueCursor: string | null;
  isDone: boolean;
  page: RevisitCard[];
}

export type LoadRevisitPage = (
  cursor: string | null
) => Effect.Effect<RevisitPage, unknown>;

export interface RevisitDeal {
  cards: RevisitCard[];
  exhausted: boolean;
}

export const dealRevisitCards = (
  loadPage: LoadRevisitPage,
  seen: ReadonlySet<string>
): Effect.Effect<RevisitDeal, unknown> =>
  Effect.gen(function* () {
    const cards: RevisitCard[] = [];
    const dealt = new Set<string>();
    let cursor: string | null = null;
    let scanned = 0;
    for (
      let requests = 0;
      scanned < REVISIT_WALK_LIMIT && requests < REVISIT_MAX_REQUESTS;
      requests += 1
    ) {
      const { continueCursor, isDone, page }: RevisitPage =
        yield* loadPage(cursor);
      for (const [index, card] of page.entries()) {
        scanned += 1;
        if (seen.has(card.id) || dealt.has(card.id)) {
          continue;
        }
        dealt.add(card.id);
        cards.push(card);
        if (cards.length === REVISIT_DECK_SIZE) {
          const lastOfView = isDone && index === page.length - 1;
          return { cards, exhausted: lastOfView };
        }
      }
      if (isDone || continueCursor === null) {
        return { cards, exhausted: true };
      }
      cursor = continueCursor;
    }
    return { cards, exhausted: true };
  });

export type RevisitDecision = "archived" | "kept";
export type RevisitMove = "archive" | "back" | "keep";

interface DeckState {
  archivedStack: string[];
  cards: RevisitCard[];
  decisions: Readonly<Record<string, RevisitDecision>>;
  exhausted: boolean;
  index: number;
  move: RevisitMove | null;
  status: "error" | "loading" | "ready";
}

const LOADING: DeckState = {
  archivedStack: [],
  cards: [],
  decisions: {},
  exhausted: false,
  index: 0,
  move: null,
  status: "loading",
};

const countOf = (
  decisions: DeckState["decisions"],
  decision: RevisitDecision
): number =>
  Object.values(decisions).filter((value) => value === decision).length;

export interface UseRevisitDeckOptions {
  onArchive: (cardId: string) => Effect.Effect<boolean, unknown>;
  onUnarchive: (cardId: string) => Effect.Effect<boolean, unknown>;
  queryArgs: CardsSearchQueryArgs | null;
}

/**
 * The deck's state and moves. `archive` and `undo` answer once they have
 * landed (for a caller that waits), and can be fired and forgotten.
 */
export interface RevisitDeck {
  archive: () => Promise<void>;
  archived: number;
  canUndo: boolean;
  current: RevisitCard | null;
  done: boolean;
  exhausted: boolean;
  finish: () => void;
  keep: () => void;
  kept: number;
  more: () => void;
  move: RevisitMove | null;
  pending: boolean;
  position: number;
  retry: () => void;
  status: DeckState["status"];
  total: number;
  undo: () => Promise<void>;
}

export function useRevisitDeck({
  onArchive,
  onUnarchive,
  queryArgs,
}: UseRevisitDeckOptions): RevisitDeck {
  const key = queryArgs ? JSON.stringify(queryArgs) : null;
  const [state, setState] = useState<DeckState>(LOADING);
  const [dealCount, setDealCount] = useState(0);
  const [pending, setPending] = useState(false);
  const seen = useRef<{ ids: Set<string>; key: string | null }>({
    ids: new Set(),
    key: null,
  });
  const busy = useRef<boolean>(false);
  const inFlight = useRef<Fiber.Fiber<boolean> | null>(null);
  const archivedStack = useRef<string[]>([]);
  const dealGeneration = useRef(0);
  const session = useRef<{ finished: boolean } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const report = useCallback((completed: boolean) => {
    const current = session.current;
    if (!current || current.finished) {
      return;
    }
    current.finished = true;
    const { decisions } = stateRef.current;
    captureEvent("revisit_finished", {
      archived: countOf(decisions, "archived"),
      completed,
      kept: countOf(decisions, "kept"),
    });
  }, []);

  const deal = useMemo(
    () => (key === null ? null : { key, round: dealCount }),
    [dealCount, key]
  );

  useScoped(() => {
    if (deal === null) {
      return Effect.void;
    }
    dealGeneration.current += 1;
    if (seen.current.key !== deal.key) {
      seen.current = { ids: new Set(), key: deal.key };
    }
    const seenIds = seen.current.ids;
    const args = JSON.parse(deal.key) as CardsSearchQueryArgs;
    setState(LOADING);
    const loadPage: LoadRevisitPage = (cursor) =>
      appCall("listLibraryCards", {
        query: {
          ...libraryQuery(args),
          limit: SEARCH_MAX_PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        },
      }).pipe(
        Effect.map(({ items, pageInfo }) => ({
          continueCursor: pageInfo.nextCursor,
          isDone: !pageInfo.hasMore,
          page: items as RevisitCard[],
        }))
      );
    // A newer deal interrupts this one.
    return dealRevisitCards(loadPage, seenIds).pipe(
      Effect.matchEffect({
        onFailure: () =>
          Effect.sync(() => setState({ ...LOADING, status: "error" })),
        onSuccess: ({ cards, exhausted }) =>
          Effect.sync(() => {
            for (const card of cards) {
              seenIds.add(card.id);
            }
            archivedStack.current = [];
            setState({ ...LOADING, cards, exhausted, status: "ready" });
            session.current = cards.length > 0 ? { finished: false } : null;
            if (cards.length > 0) {
              captureEvent("revisit_started");
            }
          }),
      }),
      Effect.forkScoped
    );
  }, [deal]);

  useScoped(
    () => Effect.addFinalizer(() => Effect.sync(() => report(false))),
    [report]
  );

  const done = state.status === "ready" && state.index >= state.cards.length;
  useScoped(
    () =>
      Effect.sync(() => {
        if (done) {
          report(true);
        }
      }),
    [done, report]
  );

  const keep = useCallback(() => {
    const { cards, index, status } = stateRef.current;
    const card = cards[index];
    if (busy.current || !card || status !== "ready") {
      return;
    }
    setState((prev) => ({
      ...prev,
      decisions: { ...prev.decisions, [card.id]: "kept" },
      index: prev.index + 1,
      move: "keep",
    }));
  }, []);

  const archive = useCallback(
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const { cards, index, status } = stateRef.current;
          const card = cards[index];
          if (busy.current || !card || status !== "ready") {
            return;
          }
          const generation = dealGeneration.current;
          busy.current = true;
          setPending(true);
          // Undo waits for it, so it runs on its own.
          const request = yield* Effect.forkDetach(
            onArchive(card.id).pipe(Effect.orElseSucceed(() => false))
          );
          inFlight.current = request;
          const archivedOk = yield* Fiber.join(request);
          inFlight.current = null;
          busy.current = false;
          setPending(false);
          if (!archivedOk || generation !== dealGeneration.current) {
            return;
          }
          archivedStack.current = [...archivedStack.current, card.id];
          const stack = archivedStack.current;
          setState((prev) =>
            prev.cards[prev.index]?.id === card.id
              ? {
                  ...prev,
                  archivedStack: stack,
                  decisions: { ...prev.decisions, [card.id]: "archived" },
                  index: prev.index + 1,
                  move: "archive",
                }
              : prev
          );
        })
      ),
    [onArchive]
  );

  const undo = useCallback(
    () =>
      Effect.runPromise(
        Effect.gen(function* () {
          if (inFlight.current) {
            yield* Fiber.await(inFlight.current);
          }
          const cardId =
            archivedStack.current[archivedStack.current.length - 1];
          if (busy.current || cardId === undefined) {
            return;
          }
          busy.current = true;
          setPending(true);
          const restored = yield* onUnarchive(cardId).pipe(
            Effect.orElseSucceed(() => false)
          );
          busy.current = false;
          setPending(false);
          if (!restored) {
            return;
          }
          archivedStack.current = archivedStack.current.filter(
            (id) => id !== cardId
          );
          const stack = archivedStack.current;
          setState((prev) => {
            const index = prev.cards.findIndex((card) => card.id === cardId);
            if (index === -1) {
              return prev;
            }
            const { [cardId]: _undone, ...decisions } = prev.decisions;
            return {
              ...prev,
              archivedStack: stack,
              decisions,
              index,
              move: "back",
            };
          });
        })
      ),
    [onUnarchive]
  );

  const more = useCallback(() => {
    report(false);
    setDealCount((count) => count + 1);
  }, [report]);

  const retry = useCallback(() => {
    setDealCount((count) => count + 1);
  }, []);

  const finish = useCallback(() => report(false), [report]);

  return useMemo(
    () => ({
      archive,
      archived: countOf(state.decisions, "archived"),
      canUndo: state.archivedStack.length > 0,
      current:
        state.status === "ready" ? (state.cards[state.index] ?? null) : null,
      done,
      exhausted: state.exhausted,
      finish,
      keep,
      kept: countOf(state.decisions, "kept"),
      more,
      move: state.move,
      pending,
      position: Math.min(state.index + 1, state.cards.length),
      retry,
      status: state.status,
      total: state.cards.length,
      undo,
    }),
    [archive, done, finish, keep, more, pending, retry, state, undo]
  );
}
