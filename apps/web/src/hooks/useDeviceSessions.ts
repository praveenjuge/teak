import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
import { fire, resource, useScoped } from "@/lib/scoped";
import type { DeviceSession } from "../lib/securitySessions";

// Actions do not subscribe: pages stay local, and a response for a
// previous account is discarded.
export function useDeviceSessions(identityKey: string | undefined) {
  const t = useTranslations("hooks.deviceSessions");
  const list = useMutation(
    v1Mutation("listSessions", { invalidates: "none" })
  ).run;
  const activeIdentity = useRef(identityKey);
  activeIdentity.current = identityKey;
  const generation = useRef(0);
  const inFlight = useRef(false);
  const [state, setState] = useState<{
    key?: string;
    rows?: DeviceSession[];
    cursor: string | null;
    failedCursor?: string | null;
    hasMore: boolean;
    loading: boolean;
    error: boolean;
  }>({ cursor: null, hasMore: false, loading: false, error: false });
  const load = useCallback(
    (cursor: string | null = null): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (
          !identityKey ||
          identityKey !== activeIdentity.current ||
          inFlight.current
        ) {
          return Effect.void;
        }
        const request = generation.current;
        inFlight.current = true;
        setState((previous) => ({ ...previous, loading: true, error: false }));
        return list({
          query: { limit: 25, ...(cursor ? { cursor } : {}) },
        }).pipe(
          Effect.match({
            onFailure: () => {
              if (request !== generation.current) {
                return;
              }
              setState((previous) => ({
                ...previous,
                key: identityKey,
                loading: false,
                error: true,
                failedCursor: cursor,
              }));
            },
            onSuccess: (result) => {
              if (request !== generation.current) {
                return;
              }
              setState((previous) => ({
                key: identityKey,
                rows: [
                  ...new Map(
                    [
                      ...(cursor ? (previous.rows ?? []) : []),
                      ...result.items,
                    ].map((row) => [row.id, row])
                  ).values(),
                ],
                cursor: result.pageInfo.nextCursor,
                hasMore: result.pageInfo.hasMore,
                loading: false,
                error: false,
              }));
            },
          }),
          Effect.ensuring(
            Effect.sync(() => {
              if (request === generation.current) {
                inFlight.current = false;
              }
            })
          )
        );
      }),
    [identityKey, list]
  );
  useScoped(
    () =>
      resource(() => {
        generation.current++;
        inFlight.current = false;
        setState({
          key: identityKey,
          cursor: null,
          hasMore: false,
          loading: false,
          error: false,
        });
        fire(load());
        return () => {
          generation.current++;
          inFlight.current = false;
        };
      }),
    [identityKey, load]
  );
  const visible = state.key === identityKey;
  return {
    sessions: visible ? state.rows : undefined,
    sessionsHasMore: visible && state.hasMore,
    sessionsLoadingMore: visible && state.loading && state.rows !== undefined,
    sessionsError: visible && state.error ? t("loadFailed") : null,
    retrySessions: () => fire(load(state.failedCursor ?? null)),
    loadMoreSessions: () => {
      if (state.hasMore) {
        fire(load(state.cursor));
      }
    },
    isCurrentIdentity: () =>
      Boolean(identityKey && identityKey === activeIdentity.current),
    refreshSessions: (): Effect.Effect<void> =>
      Effect.suspend(() => {
        if (identityKey !== activeIdentity.current) {
          return Effect.void;
        }
        generation.current++;
        inFlight.current = false;
        return load();
      }),
  };
}
