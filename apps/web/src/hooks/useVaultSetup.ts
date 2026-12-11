import { Effect } from "effect";
import { useState } from "react";
import { skipToken, useQuery } from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";
import { cardQueries } from "@/lib/queries/cards";
import { useScoped } from "@/lib/scoped";
import { useNow } from "./useNow";

export const VAULT_SETUP_MAX_MS = 45_000;

export const VAULT_SETUP_MIN_MS = 5000;

export type VaultSetupState = "loading" | "settingUp" | "ready";

export const vaultSetupState = (
  setup: { startedAt: number } | null | undefined,
  now: number,
  shownAt: number | null = null
): VaultSetupState => {
  if (setup === undefined) {
    return "loading";
  }
  if (setup !== null && now < setup.startedAt + VAULT_SETUP_MAX_MS) {
    return "settingUp";
  }
  return shownAt !== null && now < shownAt + VAULT_SETUP_MIN_MS
    ? "settingUp"
    : "ready";
};

export function useVaultSetup(): VaultSetupState {
  const profile = useQuery(accountQueries.me()).data;
  const startedAt = profile?.setupStartedAt;
  const polled = useQuery(
    cardQueries.vaultSetup(startedAt === null ? skipToken : {})
  ).data;
  let setup = polled;
  if (startedAt === null) {
    setup = null;
  } else if (polled === undefined && startedAt !== undefined) {
    setup = { startedAt };
  }
  const [shownAt, setShownAt] = useState<number | null>(null);
  const now = useNow({
    until: [
      setup ? setup.startedAt + VAULT_SETUP_MAX_MS : null,
      shownAt === null ? null : shownAt + VAULT_SETUP_MIN_MS,
    ],
  });
  const state = vaultSetupState(setup, now, shownAt);

  useScoped(
    () =>
      Effect.sync(() => {
        if (state === "settingUp" && shownAt === null) {
          setShownAt(Date.now());
        }
      }),
    [state, shownAt]
  );

  return state;
}
