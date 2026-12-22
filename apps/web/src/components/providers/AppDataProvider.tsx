import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { type ReactNode, useContext, useState } from "react";
import { keepSession } from "@/lib/accessToken";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { NO_SESSION, sessionAtom } from "@/lib/sessionAtom";

/** `sessionAtom`, for a React view. */
export const usePageSession = () => useAtomValue(sessionAtom);

/**
 * The data layer every signed-in page sits in: who is signed in, and the
 * app API's access token (`lib/accessToken.ts`). The query cache comes from
 * the router (`router.tsx`), with what a page load's server render read
 * already in it.
 */
export default function AppDataProvider({
  children,
  pageToken,
  sessionId,
  userId,
}: {
  children: ReactNode;
  pageToken: string;
  sessionId: string;
  userId: string;
}) {
  const registry = useContext(RegistryContext);
  // Set before the first child renders.
  useState(() =>
    registry.set(sessionAtom, {
      ...NO_SESSION,
      phase: "checking",
      sessionId,
      userId,
    })
  );
  useAppScoped(
    () => keepSession({ pageToken, sessionId, userId }),
    // A page's token only starts the session off, so a new one alone
    // doesn't restart it.
    [sessionId, userId]
  );
  return children;
}
