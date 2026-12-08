import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { CHECKOUT_DONE_PARAM } from "@teak/shared/polarPlans";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { accountQueries } from "@/lib/queries/account";

/** How often Plan reads the account again while it waits for Pro. */
const POLL_MS = 2000;
/** How long Plan waits for Pro before it stops reading. */
const GIVE_UP_MS = 120_000;

const CURRENT_USER_KEY = accountQueries.me().queryKey;

/**
 * Polar sends people back to Settings › Plan with `?checkout=success`, often
 * before its webhook has made the account Pro. Until Pro shows, Plan says the
 * upgrade is finishing and reads the account again; then it welcomes them
 * and drops the param. Answers whether the upgrade is still finishing.
 */
export function useCheckoutReturn(hasPremium: boolean | undefined): boolean {
  const t = useTranslations("app.settings");
  const client = useQueryClient();
  const navigate = useNavigate();
  const returned = useLocation({
    select: (location) =>
      (location.search as Record<string, unknown>)[CHECKOUT_DONE_PARAM] ===
      "success",
  });

  useEffect(() => {
    if (!returned) {
      return;
    }
    const finish = () => navigate({ href: SETTINGS_PATHS.plan, replace: true });
    if (hasPremium) {
      toast.success(t("welcomePro"));
      finish();
      return;
    }
    const poll = setInterval(() => {
      client.invalidateQueries({ queryKey: CURRENT_USER_KEY });
    }, POLL_MS);
    const giveUp = setTimeout(() => {
      toast.info(t("upgradeSlow"));
      finish();
    }, GIVE_UP_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(giveUp);
    };
  }, [client, hasPremium, navigate, returned, t]);

  return returned && hasPremium !== true;
}
