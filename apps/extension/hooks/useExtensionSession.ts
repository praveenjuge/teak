import { useCallback, useEffect, useState } from "react";
import { type Browser, browser } from "wxt/browser";
import { type AuthStateResponse, MESSAGE_TYPES } from "../types/messages";

interface User {
  email: string;
  id: string;
  image?: string;
  name?: string;
}

interface Session {
  user: User;
}

interface UseExtensionSessionResult {
  data: Session | null;
  error: Error | null;
  hasPendingFlow: boolean;
  isPending: boolean;
  notice?: string;
  pendingCount: number;
  privateSession: boolean;
  refetch: () => void;
}

export function useExtensionSession(): UseExtensionSessionResult {
  const [data, setData] = useState<Session | null>(null);
  const [isPending, setIsPending] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [hasPendingFlow, setHasPendingFlow] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [privateSession, setPrivateSession] = useState(false);

  const fetchSession = useCallback(async () => {
    setError(null);

    try {
      const state = (await browser.runtime.sendMessage({
        type: MESSAGE_TYPES.GET_AUTH_STATE,
      })) as AuthStateResponse & {
        message?: string;
        status?: string;
        notice?: string;
      };
      if (state.status === "error") {
        throw new Error(state.message || "Could not load your account.");
      }
      setNotice(typeof state.notice === "string" ? state.notice : undefined);
      setHasPendingFlow(Boolean(state.pending));
      setPendingCount(state.pendingCount ?? 0);
      setPrivateSession(Boolean(state.privateSession));
      setData(state.authenticated && state.user ? { user: state.user } : null);
    } catch (err) {
      setError(err instanceof Error ? err : new Error("Unknown error"));
      setData(null);
    } finally {
      setIsPending(false);
    }
  }, []);

  useEffect(() => {
    fetchSession();
  }, [fetchSession]);

  useEffect(() => {
    const handleChange = (
      changes: Record<string, Browser.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        areaName === "local" &&
        (changes.teakOAuthState || changes.teakPendingSaveChanged)
      ) {
        void fetchSession();
      }
    };

    browser.storage.onChanged.addListener(handleChange);
    return () => browser.storage.onChanged.removeListener(handleChange);
  }, [fetchSession]);

  return {
    data,
    error,
    hasPendingFlow,
    notice,
    pendingCount,
    privateSession,
    isPending,
    refetch: fetchSession,
  };
}
