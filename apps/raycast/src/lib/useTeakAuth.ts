import { useCallback, useEffect, useRef, useState } from "react";
import { getUserFacingErrorMessage } from "./apiErrors";
import { getTeakAccessToken } from "./oauth";

export interface TeakAuthState {
  error: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  refresh: () => void;
}

const checkCredentials = async () => {
  try {
    return {
      error: null,
      isAuthenticated: Boolean(await getTeakAccessToken()),
    };
  } catch (error) {
    return { error: getUserFacingErrorMessage(error), isAuthenticated: false };
  }
};

export function useTeakAuth(): TeakAuthState {
  const [state, setState] = useState<Omit<TeakAuthState, "refresh">>({
    error: null,
    isAuthenticated: false,
    isLoading: true,
  });
  const latestCheck = useRef(0);

  const refresh = useCallback(() => {
    latestCheck.current += 1;
    const check = latestCheck.current;
    setState((current) => ({ ...current, error: null, isLoading: true }));
    void checkCredentials().then((result) => {
      if (check === latestCheck.current) {
        setState({ ...result, isLoading: false });
      }
    });
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      latestCheck.current += 1;
    };
  }, [refresh]);

  return { ...state, refresh };
}
