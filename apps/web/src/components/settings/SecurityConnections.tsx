import { useHydrated } from "@tanstack/react-router";
import type { V1Result } from "@teak/api/operations";
import type { TeakTranslator } from "@teak/i18n";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { useState } from "react";
import { AppWindow, Laptop, LoaderCircle, Smartphone } from "vadivam";
import { v1PageItems } from "@/lib/appQueries";
import { type InfiniteQueryResult, useInfiniteQuery } from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";
import { fire } from "@/lib/scoped";
import type { ConnectionTarget, DeviceSession } from "@/lib/securitySessions";
import { RetryableQueryBoundary } from "../feedback/RetryableQueryBoundary";
import { buttonVariants } from "../ui/buttonVariants";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { SettingsListSkeleton } from "./SettingsDialog";
import { SettingsSection } from "./SettingsSection";

const BROWSER_NAMES: Record<string, string> = {
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
  safari: "Safari",
};
const SYSTEM_NAMES: Record<string, string> = {
  android: "Android",
  ios: "iOS",
  ipados: "iPadOS",
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
};
const MOBILE_SYSTEMS = new Set(["android", "ios", "ipados"]);

export function deviceName(
  session: Pick<DeviceSession, "agent" | "name">,
  t: ConnectionsTranslator
): string {
  const { agent } = session;
  if (!agent) {
    return session.name;
  }
  if (agent.kind === "extension") {
    return t("deviceExtension");
  }
  if (agent.kind !== "browser") {
    return t("deviceUnknown");
  }
  const browser =
    (agent.browser && BROWSER_NAMES[agent.browser]) || t("deviceBrowser");
  const os = agent.os && SYSTEM_NAMES[agent.os];
  return os ? t("deviceOn", { browser, os }) : browser;
}

function orderDeviceSessions<T extends { current: boolean }>(
  sessions: T[]
): T[] {
  return [
    ...sessions.filter((session) => session.current),
    ...sessions.filter((session) => !session.current),
  ];
}

export interface ConnectionIdentity {
  cacheKey: string;
  key: string;
}

export interface SecurityConnectionsProps {
  connectionIdentity?: ConnectionIdentity;
  onLoadMoreSessions: () => void;
  onRetrySessions?: () => void;
  onRevokeConnection: (
    target: ConnectionTarget
  ) => Effect.Effect<void, unknown>;
  onRevokeOtherSessions?: () => Effect.Effect<
    {
      hasMore: boolean;
      revokedCount: number;
    },
    unknown
  >;
  onRevokeSession: (
    sessionId: string,
    current: boolean
  ) => Effect.Effect<void, unknown>;
  sessions: DeviceSession[] | undefined;
  sessionsError?: string | null;
  sessionsHasMore: boolean;
  sessionsLoadingMore: boolean;
}

type ConnectionsTranslator = TeakTranslator<"settings.connections">;

const formatDate = (locale: string | undefined, date: number) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
const formatDateTime = (
  locale: string | undefined,
  date: number,
  timeZone?: string
) =>
  new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);

interface ConnectionConfirm {
  confirmLabel: string;
  description: string;
  title: string;
}

interface ConnectionRow {
  action: () => Effect.Effect<void, unknown>;
  actionLabel: string;
  confirm: ConnectionConfirm;
  current?: boolean;
  detail: string;
  /** Keeps the detail's space but hides it, as for a time not yet local. */
  detailHidden?: boolean;
  id: string;
  lastUsedAt?: number;
  mobile?: boolean;
  name: string;
}

export function deviceSignOutConfirm(
  session: {
    current: boolean;
    name: string;
    signedInAt: number;
  },
  t: ConnectionsTranslator,
  locale: string | undefined
): ConnectionConfirm {
  return session.current
    ? {
        title: t("signOutCurrentTitle"),
        description: t("signOutCurrentDescription", { name: session.name }),
        confirmLabel: t("signOut"),
      }
    : {
        title: t("signOutTitle", { name: session.name }),
        description: t("signOutDescription", {
          name: session.name,
          date: formatDateTime(locale, session.signedInAt),
        }),
        confirmLabel: t("signOut"),
      };
}

export function appDisconnectConfirm(
  name: string,
  t: ConnectionsTranslator
): ConnectionConfirm {
  return {
    title: t("disconnectTitle", { name }),
    description: t("disconnectDescription", { name }),
    confirmLabel: t("disconnect"),
  };
}

const Action = Schema.Union([
  Schema.TaggedStruct("Review", { id: Schema.String }),
  Schema.TaggedStruct("Others", {}),
  Schema.TaggedStruct("More", {}),
  Schema.TaggedStruct("Retry", {}),
]);
const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  action: Schema.String,
  detail: Schema.String,
  hidden: Schema.Boolean,
  current: Schema.Boolean,
  mobile: Schema.Boolean,
});
const ListProps = Schema.Struct({
  devices: Schema.Boolean,
  label: Schema.String,
  rows: Schema.Array(Row),
  error: Schema.NullOr(Schema.String),
  readError: Schema.NullOr(Schema.String),
  retry: Schema.String,
  current: Schema.String,
  loading: Schema.String,
  verb: Schema.String,
  busy: Schema.NullOr(Schema.String),
  empty: Schema.String,
  others: Schema.NullOr(Schema.String),
  signingOut: Schema.Boolean,
  feedback: Schema.NullOr(
    Schema.Struct({ error: Schema.Boolean, message: Schema.String })
  ),
  more: Schema.NullOr(Schema.String),
  loadingMore: Schema.Boolean,
});
type H = Html.H<typeof Action.Type>;
type ListData = typeof ListProps.Type;

const button = (h: H) =>
  h.button.attrs({ type: "button", "data-slot": "button" });
function spinner(h: H, label: string) {
  return h.span
    .attrs({ role: "status", "aria-label": label })
    .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }));
}
function readError(h: H, message: string, retry: string) {
  return h.div
    .attr("role", "alert")
    .class(
      "bg-destructive/2 flex items-center justify-between gap-3 px-4 py-3 text-sm"
    )
    .children(
      h.p.class("text-destructive").children(message),
      button(h)
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .on("click", { _tag: "Retry" })
        .children(retry)
    );
}
function renderRow(h: H, row: typeof Row.Type, p: ListData) {
  const device = row.mobile ? Smartphone : Laptop;
  const tile = h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-7 shrink-0 items-center justify-center rounded-lg text-white",
      p.devices ? "bg-blue-500" : "bg-indigo-500"
    )
    .children(Icon(h, p.devices ? device : AppWindow, { class: "size-4" }));
  const current =
    row.current &&
    h.span
      .class(
        "text-muted-foreground inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium"
      )
      .children(
        h.span.class("size-1.5 rounded-full bg-emerald-500"),
        p.current
      );
  const detail = h.p.class(
    "text-muted-foreground text-xs leading-5",
    row.hidden && "invisible"
  );
  return h.li
    .key(row.id)
    .attr("data-testid", `connection-${row.id}`)
    .class("flex items-center gap-3 px-4 py-3")
    .children(
      tile,
      h.div
        .class("min-w-0 flex-1")
        .children(
          h.div
            .class("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1")
            .children(
              h.p
                .class("min-w-0 truncate text-sm font-medium")
                .children(row.name),
              current
            ),
          (row.hidden ? detail.attr("aria-hidden", "true") : detail).children(
            row.detail
          )
        ),
      button(h)
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-muted-foreground hover:text-foreground"
        )
        .attr("aria-label", row.action)
        .disabled(p.busy !== null)
        .on("click", { _tag: "Review", id: row.id })
        .children(
          p.busy === row.id ? spinner(h, p.loading) : h.span.children(p.verb)
        )
    );
}
function others(h: H, p: ListData) {
  return h.div.class("flex flex-col items-end gap-1 px-2 py-1.5").children(
    button(h)
      .class(
        buttonVariants({ size: "sm", variant: "ghost" }),
        "text-destructive hover:bg-destructive/10 hover:text-destructive"
      )
      .disabled(p.signingOut)
      .on("click", { _tag: "Others" })
      .children(p.signingOut && spinner(h, p.loading), p.others),
    p.feedback &&
      h.p
        .class(
          "text-xs leading-5",
          p.feedback.error ? "text-destructive" : "text-muted-foreground"
        )
        .attr("role", p.feedback.error ? "alert" : "status")
        .children(p.feedback.message)
  );
}
const List = Html.component({
  name: "SecurityList",
  props: ListProps,
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const p = h.props;
    return h.div.class("divide-y").children(
      p.readError && readError(h, p.readError, p.retry),
      p.error &&
        h.p
          .class("text-destructive px-4 py-2.5 text-sm")
          .attr("role", "alert")
          .children(p.error),
      p.rows.length > 0 &&
        h.ul
          .attr("aria-label", p.label)
          .class("divide-y")
          .children(p.rows.map((row) => renderRow(h, row, p))),
      !p.rows.length &&
        (p.devices || !p.more) &&
        h.p
          .class("text-muted-foreground px-4 py-3 text-[13px] leading-5")
          .children(p.empty),
      p.others && others(h, p),
      p.more &&
        button(h)
          .class(
            buttonVariants({ variant: "ghost" }),
            "text-muted-foreground h-11 w-full rounded-none"
          )
          .disabled(p.loadingMore)
          .on("click", { _tag: "More" })
          .children(p.loadingMore ? spinner(h, p.loading) : p.more)
    );
  },
});
const MOBILE_DEVICE = /iphone|ipad|android|ios|mobile/i;

function ConnectionList({
  devices = false,
  rows,
  readFailure,
  retry,
  loadMore,
  loadingMore,
  onRevokeOtherSessions,
}: {
  devices?: boolean;
  rows: ConnectionRow[];
  readFailure?: boolean;
  retry?: () => void;
  loadMore?: () => void;
  loadingMore: boolean;
  onRevokeOtherSessions?: SecurityConnectionsProps["onRevokeOtherSessions"];
}) {
  const t = useTranslations("settings.connections");
  const ui = useTranslations("ui");
  const common = useTranslations("common");
  const locale = useIntlLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ConnectionRow | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [othersOpen, setOthersOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [feedback, setFeedback] = useState<ListData["feedback"]>(null);
  const hasOthers = onRevokeOtherSessions && rows.some((row) => !row.current);
  const revoke = (row: ConnectionRow) => {
    setBusy(row.id);
    setError(null);
    fire(
      Effect.suspend(row.action).pipe(
        Effect.catch(() => Effect.sync(() => setError(t("updateFailed")))),
        Effect.ensuring(Effect.sync(() => setBusy(null)))
      )
    );
  };
  const revokeOthers = () => {
    if (!(onRevokeOtherSessions && hasOthers)) {
      return;
    }
    setSigningOut(true);
    setFeedback(null);
    fire(
      Effect.suspend(onRevokeOtherSessions).pipe(
        Effect.match({
          onFailure: () =>
            setFeedback({ error: true, message: t("updateFailed") }),
          onSuccess: (result) =>
            setFeedback({
              error: false,
              message: result.hasMore
                ? t("otherDevicesRemaining", { count: result.revokedCount })
                : t("otherDevicesSignedOut", { count: result.revokedCount }),
            }),
        }),
        Effect.ensuring(Effect.sync(() => setSigningOut(false)))
      )
    );
  };
  function onEmit(event: typeof Action.Type) {
    switch (event._tag) {
      case "Review": {
        const row = rows.find((item) => item.id === event.id);
        if (row && !busy) {
          setPending(row);
          setConfirmOpen(true);
        }
        break;
      }
      case "Others":
        setOthersOpen(true);
        break;
      case "More":
        loadMore?.();
        break;
      case "Retry":
        retry?.();
        break;
      default:
        break;
    }
  }
  return (
    <>
      <EffectView
        component={List}
        onEmit={onEmit}
        props={{
          devices,
          busy,
          error,
          feedback,
          signingOut,
          loadingMore,
          label: t(devices ? "devicesTitle" : "appsTitle"),
          verb: t(devices ? "signOut" : "disconnect"),
          readError: readFailure ? t("devicesLoadFailed") : null,
          retry: common("tryAgain"),
          loading: ui("loading"),
          current: t("thisDevice"),
          empty: t(devices ? "noDevices" : "noApps"),
          others: hasOthers ? t("signOutOthers") : null,
          more: loadMore
            ? t(devices ? "showMoreDevices" : "showMoreApps")
            : null,
          rows: rows.map((row) => ({
            id: row.id,
            name: row.name,
            current: !!row.current,
            hidden: !!row.detailHidden,
            mobile: row.mobile || MOBILE_DEVICE.test(row.name),
            action: row.actionLabel,
            detail: row.lastUsedAt
              ? `${row.detail} · ${t("lastUsed", { date: formatDate(locale, row.lastUsedAt) })}`
              : row.detail,
          })),
        }}
      />
      {pending && rows.some((row) => row.id === pending.id) ? (
        <ConfirmDialog
          {...pending.confirm}
          onConfirm={() => revoke(pending)}
          onOpenChange={setConfirmOpen}
          open={confirmOpen}
        />
      ) : null}
      {hasOthers ? (
        <ConfirmDialog
          confirmLabel={t("signOutOthersConfirm")}
          description={t("signOutOthersDescription")}
          onConfirm={revokeOthers}
          onOpenChange={setOthersOpen}
          open={othersOpen}
          title={t("signOutOthersTitle")}
        />
      ) : null}
    </>
  );
}

const Failure = Html.component({
  name: "ConnectionFailure",
  model: Schema.Struct({}),
  props: Schema.Struct({ message: Schema.String, retry: Schema.String }),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => readError(h, h.props.message, h.props.retry),
});
function ReadError({
  message,
  retry,
}: {
  message: string;
  retry?: () => void;
}) {
  const tc = useTranslations("common");
  return (
    <EffectView
      component={Failure}
      onEmit={retry}
      props={{ message, retry: tc("tryAgain") }}
    />
  );
}
function DeviceList(props: SecurityConnectionsProps) {
  const t = useTranslations("settings.connections");
  const locale = useIntlLocale();
  // The server can't know the browser's time zone. Until hydration both
  // write the times in UTC, hidden, so the line wraps as the real one will.
  const hydrated = useHydrated();
  const timeZone = hydrated ? undefined : "UTC";
  if (!props.sessions && props.sessionsError) {
    return (
      <ReadError
        message={t("devicesLoadFailed")}
        retry={props.onRetrySessions}
      />
    );
  }
  if (!props.sessions) {
    return <SettingsListSkeleton label={t("loadingDevices")} rows={1} />;
  }
  const rows = orderDeviceSessions(props.sessions).map((session) => {
    const name = deviceName(session, t);
    const signedIn = formatDateTime(locale, session.signedInAt, timeZone);
    const detail = session.lastActiveAt
      ? t("signedInLastActive", {
          date: signedIn,
          active: formatDateTime(locale, session.lastActiveAt, timeZone),
        })
      : t("signedIn", { date: signedIn });
    return {
      id: session.id,
      name,
      current: session.current,
      mobile: MOBILE_SYSTEMS.has(session.agent?.os ?? ""),
      detail,
      detailHidden: !hydrated,
      actionLabel: t(session.current ? "signOutCurrentLabel" : "signOutLabel", {
        name,
      }),
      confirm: deviceSignOutConfirm({ ...session, name }, t, locale),
      action: () => props.onRevokeSession(session.id, session.current),
    };
  });
  return (
    <ConnectionList
      devices
      loadingMore={props.sessionsLoadingMore}
      loadMore={
        props.sessionsHasMore || props.sessionsLoadingMore
          ? props.onLoadMoreSessions
          : undefined
      }
      onRevokeOtherSessions={props.onRevokeOtherSessions}
      readFailure={Boolean(props.sessionsError)}
      retry={props.onRetrySessions}
      rows={rows}
    />
  );
}

function WorkosApps({
  onRevokeConnection,
  retryKey,
}: Pick<SecurityConnectionsProps, "onRevokeConnection"> & {
  retryKey?: string;
}) {
  const t = useTranslations("settings.connections");
  const locale = useIntlLocale();
  const {
    data: connections,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  }: InfiniteQueryResult<
    V1Result<"listConnections">["items"]
  > = useInfiniteQuery({
    ...accountQueries.connections(retryKey ? { retryKey } : {}),
    select: v1PageItems,
  });
  if (connections === undefined) {
    return <SettingsListSkeleton label={t("loadingApps")} rows={1} />;
  }
  const rows = connections.map((connection) => ({
    id: connection.consentId,
    name: connection.name,
    detail: t("connected", {
      date: formatDate(locale, connection.connectedAt),
    }),
    actionLabel: t("disconnectLabel", { name: connection.name }),
    lastUsedAt: connection.lastUsedAt,
    confirm: appDisconnectConfirm(connection.name, t),
    action: () => onRevokeConnection({ consentId: connection.consentId }),
  }));
  return (
    <ConnectionList
      loadingMore={isFetchingNextPage}
      loadMore={hasNextPage ? fetchNextPage : undefined}
      rows={rows}
    />
  );
}

export function SecurityConnections(props: SecurityConnectionsProps) {
  const t = useTranslations("settings.connections");
  const identity = props.connectionIdentity;
  return (
    <div className="flex flex-col gap-7" key={identity?.key}>
      <SettingsSection id="devices" layout="list" title={t("devicesTitle")}>
        <DeviceList {...props} />
      </SettingsSection>
      <SettingsSection id="connected-apps" layout="list" title={t("appsTitle")}>
        {identity ? (
          <RetryableQueryBoundary
            fallback={(retry) => (
              <ReadError message={t("appsLoadFailed")} retry={retry} />
            )}
            initialKey={identity.cacheKey}
            key={identity.key}
          >
            {(retryKey) => (
              <WorkosApps
                onRevokeConnection={props.onRevokeConnection}
                retryKey={retryKey}
              />
            )}
          </RetryableQueryBoundary>
        ) : (
          <SettingsListSkeleton label={t("loadingApps")} rows={1} />
        )}
      </SettingsSection>
    </div>
  );
}
