import type { Effect, Scope } from "effect";
import type { ReactNode } from "react";
import type { AppServices } from "@/lib/appStore/ui";
import { useAppScoped } from "@/lib/appStore/useAppEffects";

/** Runs what the signed-in app runs behind its pages, around a test's view. */
export function Running({
  children,
  effect,
}: {
  children?: ReactNode;
  effect: Effect.Effect<unknown, never, AppServices | Scope.Scope>;
}) {
  useAppScoped(() => effect, [effect]);
  return children;
}
