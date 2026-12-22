import { Effect, Scope } from "effect";
import { makeAppStore } from "@/lib/appQueryClient";

/**
 * An app store that stays open, for a test file's shared fixtures and for
 * tests that run no Effect. An Effect test opens its own:
 * `yield* makeAppStore()`.
 */
export const openAppStore = (policies?: Parameters<typeof makeAppStore>[0]) =>
  Effect.runSync(
    makeAppStore(policies).pipe(Scope.provide(Effect.runSync(Scope.make())))
  );
