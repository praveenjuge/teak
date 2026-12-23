import * as Atom from "effect/reactivity/Atom";
import { dataOf, skipToken } from "@/lib/appStore/store";
import { queryAtom, storeTime } from "@/lib/appStore/ui";
import { accountQueries } from "@/lib/queries/account";
import { cardQueries } from "@/lib/queries/cards";
import { after, runInScope } from "@/lib/scoped";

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

const meAtom = queryAtom(accountQueries.me());
const setupAtom = queryAtom(cardQueries.vaultSetup({}));
const noSetupAtom = queryAtom(cardQueries.vaultSetup(skipToken));

/** A new account's setup, moving on by itself as its times pass. */
export const makeVaultSetup = (): Atom.Atom<VaultSetupState> => {
  let shownAt: number | null = null;
  return Atom.readable((get) => {
    const startedAt = dataOf(get(meAtom))?.setupStartedAt;
    const polled = dataOf(get(startedAt === null ? noSetupAtom : setupAtom));
    let setup = polled;
    if (startedAt === null) {
      setup = null;
    } else if (polled === undefined && startedAt !== undefined) {
      setup = { startedAt };
    }
    const now = storeTime(get);
    const state = vaultSetupState(setup, now, shownAt);
    if (state === "settingUp" && typeof window !== "undefined") {
      shownAt ??= now;
      const ends = Math.max(
        setup ? setup.startedAt + VAULT_SETUP_MAX_MS : 0,
        shownAt + VAULT_SETUP_MIN_MS
      );
      get.addFinalizer(
        runInScope(after(ends - now + 1, () => get.refreshSelf()))
      );
    }
    return state;
  });
};
