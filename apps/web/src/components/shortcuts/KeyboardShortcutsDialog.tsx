import { Effect } from "effect";
import { onDemand } from "@/lib/lazyWithPreload";

export const KeyboardShortcutsDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ShortcutsSheet")),
    (module) => module.ShortcutsSheet
  )
);
