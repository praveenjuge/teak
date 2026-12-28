import type { TeakTranslator } from "@teak/shared/i18n";
import {
  captureEvent,
  type UpgradePlacement,
} from "@teak/shared/telemetry/analytics";
import { SETTINGS_PATHS } from "@teak/shared/web/webRoutes";
import { type ToastOptions, toast } from "@/components/ui/toast";
import { MANUAL_CLOSE_TOAST_OPTIONS, TOAST_IDS } from "@/constants/toast";
import { isCardLimitError, isRateLimitError } from "@/lib/cardErrors";

export type CreateFailureKind = "cardLimit" | "rateLimited";

export interface CreateFailureToast extends ToastOptions {
  note?: string;
}

type UpgradeToastPlacement = Extract<
  UpgradePlacement,
  "save_toast" | "composer_toast"
>;

const withNote = (message: string, note?: string) =>
  note ? `${message} ${note}` : message;

/** What the app says when a card can't be made, and its way to Pro. */
export const upgradePrompts = (
  tLimits: TeakTranslator<"forms.limits">,
  goTo: (path: string) => void
) => {
  const handleUpgrade = (placement: UpgradePlacement) => {
    captureEvent("upgrade_clicked", { placement });
    goTo(SETTINGS_PATHS.plan);
  };

  const showUpgradeToast = (
    toastId: string = TOAST_IDS.cardLimit,
    {
      note,
      placement = "save_toast",
      ...options
    }: CreateFailureToast & { placement?: UpgradeToastPlacement } = {}
  ) => {
    if (placement === "save_toast") {
      captureEvent("card_limit_reached", { source: "web" });
    }
    captureEvent("upgrade_prompt_shown", { placement });
    toast.error(withNote(tLimits("cardLimitReached"), note), {
      ...MANUAL_CLOSE_TOAST_OPTIONS,
      ...options,
      action: {
        label: tLimits("upgrade"),
        onClick: () => handleUpgrade(placement),
      },
      id: toastId,
    });
  };

  const showCreateFailure = (
    failure: unknown,
    { id, note, ...options }: CreateFailureToast = {}
  ): CreateFailureKind | null => {
    if (isCardLimitError(failure)) {
      showUpgradeToast(id, { note, ...options });
      return "cardLimit";
    }
    if (isRateLimitError(failure)) {
      toast.error(withNote(tLimits("rateLimited"), note), { ...options, id });
      return "rateLimited";
    }
    return null;
  };

  return { handleUpgrade, showCreateFailure, showUpgradeToast };
};
