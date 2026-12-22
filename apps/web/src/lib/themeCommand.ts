import { Effect, Schema } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Command from "effect/ui/Command";
import * as UiAtom from "effect/ui/UiAtom";
import { setThemePreference, themeAtom } from "./themePreference";

/** What a component lists in `reads` to show the picked theme. */
export const PickedTheme = UiAtom.share(themeAtom, { name: "PickedTheme" });

export class PickTheme extends Command.Service<PickTheme>()(
  "@teak/web/PickTheme",
  { args: { theme: Schema.Literals(["system", "light", "dark"]) } }
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<AtomRegistry.AtomRegistry>(),
      (context) =>
        ({ theme }) =>
          Effect.provideContext(setThemePreference(theme), context)
    )
  );
}
