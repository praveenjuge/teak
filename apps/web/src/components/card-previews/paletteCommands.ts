import {
  normalizeHexColor,
  paletteColorFromHex,
} from "@teak/shared/utils/colorUtils";
import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { toast } from "@/components/ui/toast";
import { UNDO_TOAST_DURATION_MS } from "@/constants/toast";
import { updateCardField } from "@/hooks/useCardMutations";
import { writer } from "@/lib/appStore/ui";
import { currentTranslations } from "@/lib/i18n";
import type { PaletteField } from "@/lib/paletteColors";
import { fire } from "@/lib/scoped";

const args = { cardId: Schema.String, hex: Schema.String };

/** Changes one color, or says it couldn't. Answers whether it did. */
const colorWriter = Effect.gen(function* () {
  const send = yield* writer(updateCardField);
  const t = yield* currentTranslations;
  return (cardId: string, field: PaletteField, hex: string) =>
    send({ cardId, field, value: hex }).pipe(
      Effect.match({
        onFailure: () => {
          toast.error(t().t("cardPreviews.palette")("saveFailed"));
          return false;
        },
        onSuccess: () => true,
      })
    );
});

export class AddColor extends Command.Service<AddColor>()("palette/AddColor", {
  args,
  success: Schema.Boolean,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      colorWriter,
      (write) =>
        ({ cardId, hex }) =>
          write(cardId, "addColor", hex)
    )
  );
}

/** Removes a color, and offers to put it back. */
export class RemoveColor extends Command.Service<RemoveColor>()(
  "palette/RemoveColor",
  { args }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const write = yield* colorWriter;
      const t = yield* currentTranslations;
      return ({ cardId, hex: stored }) => {
        // A stored swatch can carry alpha (`#FF000080` saved from text): the
        // server takes its `#RRGGBB` and removes it by that.
        const hex = normalizeHexColor(stored);
        if (!hex) {
          return Effect.void;
        }
        return Effect.map(write(cardId, "removeColor", hex), (removed) => {
          if (!removed) {
            return;
          }
          const words = t();
          toast.success(words.t("cardPreviews.palette")("removed", { hex }), {
            duration: UNDO_TOAST_DURATION_MS,
            id: `palette-remove-${cardId}-${hex}`,
            action: {
              label: words.t("common")("undo"),
              onClick: () =>
                fire(
                  write(
                    cardId,
                    "addColor",
                    paletteColorFromHex(stored)?.hex ?? hex
                  )
                ),
            },
          });
        });
      };
    })
  );
}
