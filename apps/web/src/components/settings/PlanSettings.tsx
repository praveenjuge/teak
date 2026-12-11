import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import type { Effect } from "effect";
import type { ReactNode } from "react";
import { ArrowUpRight, Sparkles } from "vadivam-react";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { CustomerPortalButton } from "./CustomerPortalButton";
import {
  SettingsCaption,
  SettingsGroup,
  SettingsPageIntro,
  SettingsRow,
  SettingsStack,
} from "./SettingsSection";
import { SettingValueSkeleton } from "./SettingValueSkeleton";
import { ProFeatureList, UpgradeCard } from "./SubscriptionSection";

export interface PlanCheckout {
  loadingPlanId: string | null;
  monthlyPlanId: string;
  onCheckout: (planId: string) => void;
  yearlyPlanId: string;
}

interface UsageMeterProps {
  count: number;
  limit: number;
}

/** "N of 200 cards" with a slim bar, for the right side of a row. */
export function UsageMeter({ count, limit }: UsageMeterProps) {
  const t = useTranslations("settings.plan");
  const locale = useIntlLocale();
  const used = Math.min(count, limit);
  const percent = limit > 0 ? Math.round((used / limit) * 100) : 0;
  const format = (value: number) => value.toLocaleString(locale);
  const usage = t("usage", { count: format(count), limit: format(limit) });
  return (
    <div className="flex items-center gap-3">
      <div
        aria-label={t("usageLabel")}
        aria-valuemax={limit}
        aria-valuemin={0}
        aria-valuenow={used}
        aria-valuetext={usage}
        className="bg-muted h-1.5 w-20 overflow-hidden rounded-full sm:w-28"
        role="progressbar"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500",
            percent >= 90 ? "bg-destructive" : "bg-primary"
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-muted-foreground text-sm whitespace-nowrap tabular-nums">
        {usage}
      </span>
    </div>
  );
}

/** "M cards left", or "Limit reached" in red once the plan is full. */
export function UsageRemaining({ count, limit }: UsageMeterProps) {
  const t = useTranslations("settings.plan");
  return count >= limit ? (
    <span className="text-destructive">{t("limitReachedShort")}</span>
  ) : (
    <span>{t("remaining", { count: limit - count })}</span>
  );
}

function ProHero() {
  const t = useTranslations("settings.plan");
  return (
    <div className="fade-in-0 animate-in bg-card flex items-center gap-4 rounded-xl border px-5 py-5 duration-300">
      <span
        aria-hidden
        className="border-primary/35 text-primary flex size-10 shrink-0 items-center justify-center rounded-[10px] border"
      >
        <Sparkles className="size-5" strokeWidth={1.6} />
      </span>
      <div className="min-w-0">
        <p className="text-primary text-[11px] leading-4 font-semibold tracking-[0.12em] uppercase">
          {t("proEyebrow")}
        </p>
        <p className="mt-0.5 text-[17px] leading-6 font-semibold tracking-tight">
          {t("proTitle")}
        </p>
        <p className="text-muted-foreground text-[13px] leading-5">
          {t("proThanks")}
        </p>
      </div>
    </div>
  );
}

interface PlanSettingsProps {
  accountLoading: boolean;
  cardCount: number;
  checkout: PlanCheckout;
  /** When a cancelled Pro plan stops (ISO 8601), or null while it renews. */
  endsAt?: string | null;
  /** Back from checkout, waiting for the account to turn Pro. */
  finishingUpgrade?: boolean;
  hasPremium?: boolean;
  onCreateCustomerPortal: () => Effect.Effect<void>;
}

export function PlanSettings({
  accountLoading,
  cardCount,
  checkout,
  endsAt,
  finishingUpgrade,
  hasPremium,
  onCreateCustomerPortal,
}: PlanSettingsProps) {
  const t = useTranslations("settings.plan");
  const tPages = useTranslations("settings.pages");
  const tContent = useTranslations("settings.content");
  const locale = useIntlLocale();
  const pro = !accountLoading && hasPremium;
  const free = !(accountLoading || hasPremium);
  const ending = pro && endsAt ? new Date(endsAt) : null;

  let usage: ReactNode = (
    <span aria-hidden className="flex items-center gap-3">
      <SettingValueSkeleton className="mx-0 h-1.5 w-24" />
      <SettingValueSkeleton className="mx-0 w-24" />
    </span>
  );
  if (pro) {
    usage = (
      <span className="text-muted-foreground text-sm">
        {t("unlimited", { count: cardCount })}
      </span>
    );
  } else if (free) {
    usage = <UsageMeter count={cardCount} limit={FREE_TIER_LIMIT} />;
  }

  return (
    <>
      <SettingsPageIntro title={tPages("plan.title")} />
      <SettingsStack>
        {pro ? <ProHero /> : null}
        <section
          aria-labelledby="current-plan-title"
          className="scroll-mt-20"
          id="current-plan"
        >
          <SettingsGroup>
            <SettingsRow
              action={
                accountLoading ? null : (
                  <Badge
                    className="fade-in-0 animate-in duration-300"
                    variant={hasPremium ? "default" : "outline"}
                  >
                    {hasPremium ? tContent("pro") : tContent("freePlan")}
                  </Badge>
                )
              }
              description={
                ending
                  ? t("endsOn", {
                      date: ending.toLocaleDateString(locale, {
                        dateStyle: "long",
                      }),
                    })
                  : null
              }
              label={t("currentTitle")}
              labelId="current-plan-title"
            />
            <SettingsRow
              action={usage}
              description={
                free ? (
                  <UsageRemaining count={cardCount} limit={FREE_TIER_LIMIT} />
                ) : null
              }
              label={t("usageLabel")}
            />
            {free && cardCount >= FREE_TIER_LIMIT ? (
              <p
                className="text-destructive px-4 py-2.5 text-[13px] leading-5"
                role="status"
              >
                {t("limitReached")}
              </p>
            ) : null}
            {pro ? (
              <SettingsRow
                action={
                  <CustomerPortalButton
                    aria-label={
                      ending ? t("keepPro") : tContent("manageSubscription")
                    }
                    className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-sm"
                    onCreatePortal={onCreateCustomerPortal}
                  >
                    {ending ? t("keepPro") : tContent("manageSubscription")}
                    <ArrowUpRight className="size-3.5" />
                  </CustomerPortalButton>
                }
                label={t("billingTitle")}
              />
            ) : null}
          </SettingsGroup>
        </section>
        {pro ? (
          <section
            aria-labelledby="pro-features-title"
            className="space-y-2"
            id="pro-features"
          >
            <SettingsCaption
              id="pro-features-title"
              title={t("includedTitle")}
            />
            <SettingsGroup>
              <ProFeatureList />
            </SettingsGroup>
          </section>
        ) : null}
        {free && finishingUpgrade ? (
          <p
            className="bg-card text-muted-foreground rounded-xl border px-5 py-4 text-[13px] leading-5"
            role="status"
          >
            {t("finishingUpgrade")}
          </p>
        ) : null}
        {free && !finishingUpgrade ? <UpgradeCard {...checkout} /> : null}
      </SettingsStack>
    </>
  );
}
