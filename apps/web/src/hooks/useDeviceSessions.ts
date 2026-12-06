import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { api } from "@teak/shared/appApi";
import { useCallback, useEffect, useRef, useState } from "react";
import { appMutation } from "@/lib/appQueries";
import type { DeviceSession } from "../lib/securitySessions";

// Actions do not subscribe: pages stay local, and a response for a
// previous account is discarded.
export function useDeviceSessions(identityKey: string | undefined) {
  const t = useTranslations("hooks.deviceSessions");
  const list = useMutation(
    appMutation(api.securitySessions.listAuthkitSessions, {
      invalidates: "none",
    })
  ).mutateAsync;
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
    async (cursor: string | null = null) => {
      if (
        !identityKey ||
        identityKey !== activeIdentity.current ||
        inFlight.current
      ) {
        return;
      }
      const request = generation.current;
      inFlight.current = true;
      setState((previous) => ({ ...previous, loading: true, error: false }));
      try {
        const result = await list({ paginationOpts: { cursor, numItems: 25 } });
        if (request !== generation.current) {
          return;
        }
        setState((previous) => ({
          key: identityKey,
          rows: [
            ...new Map(
              [...(cursor ? (previous.rows ?? []) : []), ...result.page].map(
                (row) => [row.id, row]
              )
            ).values(),
          ],
          cursor: result.continueCursor || null,
          hasMore: !result.isDone,
          loading: false,
          error: false,
        }));
      } catch {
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
      } finally {
        if (request === generation.current) {
          inFlight.current = false;
        }
      }
    },
    [identityKey, list]
  );
  useEffect(() => {
    generation.current++;
    inFlight.current = false;
    setState({
      key: identityKey,
      cursor: null,
      hasMore: false,
      loading: false,
      error: false,
    });
    void load();
    return () => {
      generation.current++;
      inFlight.current = false;
    };
  }, [identityKey, load]);
  const visible = state.key === identityKey;
  return {
    sessions: visible ? state.rows : undefined,
    sessionsHasMore: visible && state.hasMore,
    sessionsLoadingMore: visible && state.loading && state.rows !== undefined,
    sessionsError: visible && state.error ? t("loadFailed") : null,
    retrySessions: () => void load(state.failedCursor ?? null),
    loadMoreSessions: () => {
      if (state.hasMore) {
        void load(state.cursor);
      }
    },
    isCurrentIdentity: () =>
      Boolean(identityKey && identityKey === activeIdentity.current),
    refreshSessions: () => {
      if (identityKey !== activeIdentity.current) {
        return Promise.resolve();
      }
      generation.current++;
      inFlight.current = false;
      return load();
    },
  };
}
