import type { V1Result } from "@teak/api/operations";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { type ReactNode, useRef, useState } from "react";
import { Copy, Mail } from "vadivam-react";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { isRateLimitError } from "../../lib/cardErrors";
import { copyText } from "../../lib/clipboard";
import { fire } from "../../lib/scoped";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { formatRelativeTime } from "./importExportFormat";
import { SettingsSection, SettingsTile } from "./SettingsSection";
import { SettingsSwitch } from "./SettingsSwitch";

export type InboundEmailState = V1Result<"getEmailSaving">;

export interface InboundEmailPanelProps {
  onDisable: () => Effect.Effect<unknown, unknown>;
  onEnable: () => Effect.Effect<unknown, unknown>;
  state: InboundEmailState | null | undefined;
}

const senderName = (chunks: ReactNode) => (
  <span className="font-medium">{chunks}</span>
);

function MiddleTruncatedAddress({ address }: { address: string }) {
  const at = address.lastIndexOf("@");
  const middle = at > 0 ? at : Math.ceil(address.length / 2);
  return (
    <span
      className="bg-muted flex h-8 min-w-0 flex-1 items-center rounded-md px-3 font-mono text-[13px]"
      data-slot="inbound-address"
      title={address}
    >
      <span className="min-w-0 truncate">{address.slice(0, middle)}</span>
      <span className="shrink-0">{address.slice(middle)}</span>
    </span>
  );
}

export function InboundEmailSection({
  onDisable,
  onEnable,
  state,
}: InboundEmailPanelProps) {
  const t = useTranslations("settings.inboundEmail");
  const tc = useTranslations("common");
  const tFormat = useTranslations("settings.format");
  const tIntegrations = useTranslations("settings.integrations");
  const locale = useIntlLocale();
  const now = useHydratedNow();
  const [busy, setBusy] = useState<"enable" | "disable" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<boolean>(false);

  const run = (
    action: "enable" | "disable",
    change: () => Effect.Effect<unknown, unknown>
  ) => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setBusy(action);
    setError(null);
    fire(
      change().pipe(
        Effect.catch((caught) =>
          Effect.sync(() =>
            setError(
              t(isRateLimitError(caught) ? "rateLimited" : "genericError")
            )
          )
        ),
        Effect.ensuring(
          Effect.sync(() => {
            inFlight.current = false;
            setBusy(null);
          })
        )
      )
    );
  };

  const copy = (address: string) =>
    fire(
      copyText(address, {
        copied: t("addressCopied"),
        failed: t("copyFailed"),
      })
    );

  const intro = t("intro");
  const title = tIntegrations("saveByEmailTitle");
  const section = (props: {
    action?: ReactNode;
    children?: ReactNode;
    description?: ReactNode;
  }) => (
    <SettingsSection
      action={props.action}
      description={props.description ?? intro}
      flush
      icon={<SettingsTile icon={Mail} tone="blue" />}
      id="save-by-email"
      title={title}
    >
      {props.children}
    </SettingsSection>
  );

  if (state === undefined) {
    return section({
      action: (
        <span
          aria-busy="true"
          className="bg-muted block h-[22px] w-[38px] animate-pulse rounded-full"
          role="status"
        >
          <span className="sr-only">{t("loading")}</span>
        </span>
      ),
    });
  }

  const errorLine = error ? (
    <p className="text-destructive px-4 py-2.5 text-xs leading-5" role="alert">
      {error}
    </p>
  ) : null;

  if (!state?.enabled) {
    const unverified = state ? !state.senderVerified : false;
    return section({
      action: (
        <>
          {busy === "enable" ? <Spinner aria-label={t("turnOn")} /> : null}
          <SettingsSwitch
            checked={false}
            disabled={state === null || unverified || busy !== null}
            label={title}
            onCheckedChange={() => run("enable", onEnable)}
          />
        </>
      ),
      description: unverified
        ? t.rich("verifyToTurnOn", {
            sender: state?.sender ?? "",
            strong: senderName,
          })
        : intro,
      children: errorLine,
    });
  }

  const lastReceived =
    state.lastReceivedAt === null || now === null
      ? null
      : t("lastReceived", {
          when: formatRelativeTime(state.lastReceivedAt, now, tFormat, locale),
        });

  return section({
    action: (
      <>
        {busy === "disable" ? <Spinner aria-label={t("turnOff")} /> : null}
        <SettingsSwitch
          checked
          disabled={busy !== null}
          label={title}
          onCheckedChange={() => run("disable", onDisable)}
        />
      </>
    ),
    children: (
      <>
        <div className="flex min-w-0 items-center gap-2 px-4 py-3">
          <MiddleTruncatedAddress address={state.address} />
          <Button
            aria-label={t("copyAddress")}
            onClick={() => copy(state.address)}
            size="sm"
            variant="outline"
          >
            <Copy />
            {tc("copy")}
          </Button>
        </div>
        <p className="text-muted-foreground flex flex-wrap gap-x-2 px-4 py-2.5 text-[13px] leading-5">
          <span>
            {t.rich(state.senderVerified ? "sendFrom" : "unverified", {
              sender: state.sender,
              strong: senderName,
            })}
          </span>
          {lastReceived ? <span>{lastReceived}</span> : null}
        </p>
        {errorLine}
      </>
    ),
  });
}
