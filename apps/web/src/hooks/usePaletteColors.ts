import { useTranslations } from "@teak/i18n/react";
import {
  normalizeHexColor,
  paletteColorFromHex,
} from "@teak/shared/utils/colorUtils";
import { Effect } from "effect";
import { useCallback } from "react";
import { toast } from "@/components/ui/toast";
import { fire } from "@/lib/scoped";
import { UNDO_TOAST_DURATION_MS } from "../constants/toast";
import type { PaletteField } from "../lib/paletteColors";
import { useUpdateCardField } from "./useCardMutations";

export interface PaletteColorsControl {
  addColor: (hex: string) => Effect.Effect<boolean>;
  removeColor: (hex: string) => Effect.Effect<void>;
}

export function usePaletteColors(
  cardId: string | undefined
): PaletteColorsControl {
  const t = useTranslations("cardPreviews.palette");
  const tc = useTranslations("common");
  const updateCardField = useUpdateCardField();

  const write = useCallback(
    (field: PaletteField, value: string) => {
      // An added color is saved as the server saves it (alpha kept, so Undo
      // restores a removed color exactly); a removed one goes by its RGB.
      const hex =
        field === "addColor"
          ? paletteColorFromHex(value)?.hex
          : normalizeHexColor(value);
      if (!(cardId && hex)) {
        return Effect.succeed(false);
      }
      return updateCardField({ cardId, field, value: hex }).pipe(
        Effect.match({
          onFailure: () => {
            toast.error(t("saveFailed"));
            return false;
          },
          onSuccess: () => true,
        })
      );
    },
    [cardId, t, updateCardField]
  );

  const addColor = useCallback(
    (value: string) => write("addColor", value),
    [write]
  );

  const removeColor = useCallback(
    (value: string) => {
      // A stored swatch, which can carry alpha (`#FF000080` saved from text):
      // the server takes its `#RRGGBB` and removes it by that.
      const hex = normalizeHexColor(value);
      if (!hex) {
        return Effect.void;
      }
      return Effect.map(write("removeColor", hex), (removed) => {
        if (!removed) {
          return;
        }
        toast.success(t("removed", { hex }), {
          duration: UNDO_TOAST_DURATION_MS,
          id: `palette-remove-${cardId ?? ""}-${hex}`,
          action: {
            label: tc("undo"),
            onClick: () => fire(write("addColor", value)),
          },
        });
      });
    },
    [cardId, t, tc, write]
  );

  return { addColor, removeColor };
}
