import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { useRef } from "react";
import { v1PageItems } from "@/lib/appQueries";
import { skipToken, useAppStore, useInfiniteQuery } from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";
import { fire } from "@/lib/scoped";
import type { DeviceSession } from "../lib/securitySessions";

// A device that signs in again between two pages can come back on both.
const selectSessions = (
  data: Parameters<typeof v1PageItems<DeviceSession>>[0]
): DeviceSession[] => [
  ...new Map(v1PageItems(data).map((row) => [row.id, row])).values(),
];

/**
 * The account's signed-in devices. The page's loader starts the first page
 * (`firstLoadQueries`), so a page load renders the real list and the rows
 * below it don't move when it arrives.
 */
export function useDeviceSessions(identityKey: string | undefined) {
  const t = useTranslations("hooks.deviceSessions");
  const store = useAppStore();
  const activeIdentity = useRef(identityKey);
  activeIdentity.current = identityKey;
  const options = accountQueries.sessions(identityKey ? {} : skipToken);
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      ...options,
      select: selectSessions,
      throwOnError: false,
    });
  const refreshSessions = (): Effect.Effect<void> =>
    Effect.suspend(() =>
      identityKey && identityKey === activeIdentity.current
        ? store.invalidateQueries({ queryKey: options.queryKey })
        : Effect.void
    );
  return {
    sessions: identityKey ? data : undefined,
    sessionsHasMore: Boolean(identityKey) && hasNextPage,
    sessionsLoadingMore: isFetchingNextPage,
    sessionsError: identityKey && error ? t("loadFailed") : null,
    // Reads every loaded page again, so a failed refresh can't leave a
    // signed-out device listed; "Show more devices" still reads the next.
    retrySessions: () => fire(refreshSessions()),
    loadMoreSessions: () => {
      if (hasNextPage) {
        fetchNextPage();
      }
    },
    isCurrentIdentity: () =>
      Boolean(identityKey && identityKey === activeIdentity.current),
    refreshSessions,
  };
}
