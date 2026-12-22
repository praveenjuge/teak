import { useNavigate } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { useMemo } from "react";
import { upgradePrompts } from "@/lib/upgradePrompts";

export type {
  CreateFailureKind,
  CreateFailureToast,
} from "@/lib/upgradePrompts";

export function useUpgradeAction() {
  const navigate = useNavigate();
  const tLimits = useTranslations("forms.limits");
  return useMemo(
    () =>
      upgradePrompts(tLimits, (path) => {
        navigate({ href: path });
      }),
    [navigate, tLimits]
  );
}
