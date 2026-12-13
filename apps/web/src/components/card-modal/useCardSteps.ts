import { Effect } from "effect";
import { useCallback, useRef } from "react";
import { fire, useScoped } from "@/lib/scoped";

export function useCardSteps({
  cardId,
  onStep,
  open,
  readyToLeave,
}: {
  cardId?: string | null;
  onStep?: (direction: 1 | -1) => void;
  open: boolean;
  readyToLeave: () => Effect.Effect<boolean>;
}) {
  const latest = useRef({ cardId, onStep, open, readyToLeave });
  latest.current = { cardId, onStep, open, readyToLeave };
  const queued = useRef(0);
  const running = useRef<boolean>(false);
  const landingFrom = useRef<string | null | undefined>(undefined);

  useScoped(
    () =>
      Effect.sync(() => {
        if (landingFrom.current !== cardId) {
          landingFrom.current = undefined;
        }
      }),
    [cardId]
  );

  useScoped(
    () =>
      Effect.sync(() => {
        if (!open) {
          queued.current = 0;
          landingFrom.current = undefined;
        }
      }),
    [open]
  );

  const run = useCallback(() => {
    if (running.current) {
      return;
    }
    running.current = true;
    fire(
      Effect.gen(function* () {
        while (queued.current !== 0) {
          const ready = yield* latest.current.readyToLeave();
          if (!(ready && latest.current.open)) {
            queued.current = 0;
            return;
          }
          if (queued.current !== 0) {
            const direction = Math.sign(queued.current) as 1 | -1;
            queued.current -= direction;
            landingFrom.current = latest.current.cardId ?? null;
            latest.current.onStep?.(direction);
          }
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            running.current = false;
          })
        )
      )
    );
  }, []);

  return useCallback(
    (direction: 1 | -1, { repeat = false }: { repeat?: boolean } = {}) => {
      if (repeat && (running.current || landingFrom.current !== undefined)) {
        return;
      }
      queued.current += direction;
      run();
    },
    [run]
  );
}
