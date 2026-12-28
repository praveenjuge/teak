import type { V1Result } from "@teak/api/operations";
import type { TeakTranslator } from "@teak/shared/i18n";
import { Effect, Layer, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import { AppWindow, Laptop, Smartphone } from "vadivam";
import { v1Mutation, v1PageItems } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import {
  detached,
  fetchNextPage,
  type Pages,
  readAgain,
  StoreService,
  sharePagesBy,
  writer,
} from "@/lib/appStore/ui";
import { clock } from "@/lib/clock";
import { I18n, type Translations } from "@/lib/i18n";
import { accountQueries } from "@/lib/queries/account";
import { signOut } from "@/lib/sign-out-client";
import { buttonVariants } from "../ui/buttonVariants";
import { Confirmation } from "../ui/Confirmation";
import { spinner } from "../ui/parts";
import {
  iconTile,
  listSkeleton,
  neighborOf,
  settingsList,
} from "./settingsView";
import "@/lib/settingsEnglish";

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
const MOBILE_DEVICE = /iphone|ipad|android|ios|mobile/i;

type DeviceSession = V1Result<"listSessions">["items"][number];
type ConnectionsTranslator = TeakTranslator<"settings.connections">;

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

const formatDate = (
  locale: string | undefined,
  date: number,
  options?: Intl.DateTimeFormatOptions
) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", ...options }).format(
    date
  );

// A list's owner is the account it belongs to, so a switch of account in
// another tab can't show or act on the last one's rows. It stays in the
// browser: `retryKey` is part of the store's key, not of the request.
const optionsOf = {
  apps: (owner: string) => accountQueries.connections({ retryKey: owner }),
  devices: (_owner: string) => accountQueries.sessions(),
};
const Kind = Schema.Literals(["apps", "devices"]);
type Kind = typeof Kind.Type;

const Sessions = sharePagesBy("DeviceSessions", (owner: string) => ({
  ...optionsOf.devices(owner),
  // A device that signs in again between two pages can come back on both.
  select: (
    data: Parameters<typeof v1PageItems<DeviceSession>>[0]
  ): DeviceSession[] => [
    ...new Map(v1PageItems(data).map((row) => [row.id, row])).values(),
  ],
}));
const Connections = sharePagesBy("ConnectedApps", (owner: string) => ({
  ...optionsOf.apps(owner),
  select: v1PageItems<V1Result<"listConnections">["items"][number]>,
}));

const Row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  detail: Schema.String,
  /** Keeps the detail's space but hides it: a time that isn't local yet. */
  hidden: Schema.Boolean,
  current: Schema.Boolean,
  mobile: Schema.Boolean,
  action: Schema.String,
  confirm: Schema.Struct({
    title: Schema.String,
    description: Schema.String,
    confirmLabel: Schema.String,
  }),
});
type Row = typeof Row.Type;

const Message = UiSchema.TaggedEnum({
  ClickedRow: { id: Schema.String },
  ClickedOthers: {},
  ClickedMore: {},
  ClickedRetry: {},
  Cancelled: {},
  Confirmed: {},
  Removed: { id: Schema.String },
  RemovedOthers: { count: Schema.Number, hasMore: Schema.Boolean },
  FailedRow: {},
  FailedOthers: {},
  Finished: {},
});

class RemoveRow extends Command.Service<RemoveRow>()("settings/RemoveRow", {
  args: { current: Schema.Boolean, id: Schema.String, kind: Kind },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const disconnect = yield* writer(v1Mutation("disconnectConnection"));
      const revoke = yield* writer(v1Mutation("revokeSession"));
      return ({ current, id, kind }) =>
        (kind === "apps"
          ? Effect.asVoid(disconnect({ params: { consentId: id } }))
          : revoke({ params: { sessionId: id } }).pipe(
              Effect.andThen(
                current
                  ? signOut
                  : readAgain(accountQueries.sessions()).pipe(
                      Effect.provideService(StoreService, store)
                    )
              ),
              // Leaving the page mustn't stop the sign-out that follows.
              detached
            )
        ).pipe(
          Effect.match({
            onSuccess: () => Message.Removed({ id }),
            onFailure: () => Message.FailedRow(),
          })
        );
    })
  );
}

// Never signs out this device: the server skips the calling session.
class SignOutOthers extends Command.Service<SignOutOthers>()(
  "settings/SignOutOthers",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* StoreService;
      const send = yield* writer(v1Mutation("revokeOtherSessions"));
      return () =>
        send({}).pipe(
          Effect.tap(() =>
            readAgain(accountQueries.sessions()).pipe(
              Effect.provideService(StoreService, store)
            )
          ),
          Effect.match({
            onSuccess: ({ hasMore, revokedCount }) =>
              Message.RemovedOthers({ count: revokedCount, hasMore }),
            onFailure: () => Message.FailedOthers(),
          })
        );
    })
  );
}

const ListArgs = { kind: Kind, owner: Schema.String };

class ShowMore extends Command.Service<ShowMore>()("settings/ShowMore", {
  args: ListArgs,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      StoreService,
      (store) =>
        ({ kind, owner }) =>
          fetchNextPage(optionsOf[kind](owner)).pipe(
            Effect.provideService(StoreService, store),
            Effect.ignore,
            Effect.as(Message.Finished())
          )
    )
  );
}

// Every loaded page again, so a failed read can't leave a signed-out device
// listed; "Show more" still reads the next.
class ReadList extends Command.Service<ReadList>()("settings/ReadList", {
  args: ListArgs,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      StoreService,
      (store) =>
        ({ kind, owner }) =>
          readAgain(optionsOf[kind](owner)).pipe(
            Effect.provideService(StoreService, store),
            Effect.as(Message.Finished())
          )
    )
  );
}

const Model = Schema.Struct({
  /** The row asked about, or `others`. */
  asked: Schema.NullOr(Schema.String),
  asking: Schema.Boolean,
  /** The row or `others` being signed out. */
  busy: Schema.NullOr(Schema.String),
  failed: Schema.Boolean,
  /** The row focus goes to once `busy` is gone. */
  next: Schema.NullOr(Schema.String),
  others: Schema.NullOr(
    Schema.Struct({
      count: Schema.Number,
      result: Schema.Literals(["done", "failed", "more"]),
    })
  ),
  /** Removed here, so gone at once, before the list is read again. */
  removed: Schema.Array(Schema.String),
});
type Model = typeof Model.Type;
const ListProps = Schema.Struct({
  kind: Kind,
  owner: Schema.String,
  loadingMore: Schema.Boolean,
  more: Schema.Boolean,
  readFailed: Schema.Boolean,
  /** Null while the first page loads. */
  rows: Schema.NullOr(Schema.Array(Row)),
});
type ListProps = typeof ListProps.Type;
type H = Html.H<typeof Message.Type>;

const OTHERS = "others";
const rowButton = Html.ref("RemoveRow", "button");
const button = (h: H) =>
  h.button.attrs({ type: "button", "data-slot": "button" });

const rowsLeft = ({ rows }: ListProps, { removed }: Model) =>
  rows?.filter(({ id }) => !removed.includes(id)) ?? null;

function readError(h: H, kind: Kind, { t }: Translations) {
  return h.div
    .attr("role", "alert")
    .class(
      "bg-destructive/2 flex items-center justify-between gap-3 px-4 py-3 text-sm"
    )
    .children(
      h.p
        .class("text-destructive")
        .children(t("settings.connections")(`${kind}LoadFailed`)),
      button(h)
        .class(buttonVariants({ size: "sm", variant: "outline" }))
        .on("click", Message.ClickedRetry())
        .children(t("common")("tryAgain"))
    );
}

function rowView(
  h: H,
  row: Row,
  { busy, kind }: { busy: string | null; kind: Kind },
  { t: translations }: Translations
) {
  const t = translations("settings.connections");
  const device = row.mobile ? Smartphone : Laptop;
  const detail = h.p
    .class("text-muted-foreground text-xs leading-5", row.hidden && "invisible")
    .children(row.detail);
  return h.li
    .key(row.id)
    .attr("data-testid", `connection-${row.id}`)
    .class("flex items-center gap-3 px-4 py-3")
    .children(
      kind === "devices"
        ? iconTile(h, device, "bg-blue-500 text-white")
        : iconTile(h, AppWindow, "bg-indigo-500 text-white"),
      h.div
        .class("min-w-0 flex-1")
        .children(
          h.div
            .class("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1")
            .children(
              h.p
                .class("min-w-0 truncate text-sm font-medium")
                .children(row.name),
              row.current &&
                h.span
                  .class(
                    "text-muted-foreground inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium"
                  )
                  .children(
                    h.span.class("size-1.5 rounded-full bg-emerald-500"),
                    t("thisDevice")
                  )
            ),
          row.hidden ? detail.attr("aria-hidden", "true") : detail
        ),
      button(h)
        .ref(rowButton.at(row.id))
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-muted-foreground hover:text-foreground"
        )
        .attr("aria-label", row.action)
        .disabled(busy !== null)
        .on("click", Message.ClickedRow({ id: row.id }))
        .children(
          busy === row.id
            ? spinner(h, translations("ui")("loading"))
            : t(kind === "devices" ? "signOut" : "disconnect")
        )
    );
}

function othersView(
  h: H,
  { busy, others }: Model,
  hasOthers: boolean,
  { t: translations }: Translations
) {
  const t = translations("settings.connections");
  const said = (result: NonNullable<typeof others>) => {
    if (result.result === "failed") {
      return t("updateFailed");
    }
    return result.result === "more"
      ? t("otherDevicesRemaining", { count: result.count })
      : t("otherDevicesSignedOut", { count: result.count });
  };
  const failed = others?.result === "failed";
  return h.div.class("flex flex-col items-end gap-1 px-2 py-1.5").children(
    // Goes with the last other device; what was signed out stays said.
    hasOthers &&
      button(h)
        .class(
          buttonVariants({ size: "sm", variant: "ghost" }),
          "text-destructive hover:bg-destructive/10 hover:text-destructive"
        )
        .disabled(busy !== null)
        .on("click", Message.ClickedOthers())
        .children(
          busy === OTHERS && spinner(h, translations("ui")("loading")),
          t("signOutOthers")
        ),
    others &&
      h.p
        .class(
          "text-xs leading-5",
          failed ? "text-destructive" : "text-muted-foreground"
        )
        .attr("role", failed ? "alert" : "status")
        .children(said(others))
  );
}

const ConnectionList = Html.component({
  name: "ConnectionList",
  props: ListProps,
  model: Model,
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: () => ({
      asked: null,
      asking: false,
      busy: null,
      failed: false,
      next: null,
      others: null,
      removed: [],
    }),
    update: {
      // `asked` outlives `asking`, so the closing dialog keeps its words.
      ClickedRow: ($, { id }) =>
        $.model.busy === null ? $.evolve({ asked: id, asking: true }) : $.model,
      ClickedOthers: ($) =>
        $.model.busy === null
          ? $.evolve({ asked: OTHERS, asking: true })
          : $.model,
      ClickedMore: ($) =>
        $.props.loadingMore
          ? $.model
          : $.run(ShowMore.make({ kind: $.props.kind, owner: $.props.owner })),
      ClickedRetry: ($) =>
        $.run(ReadList.make({ kind: $.props.kind, owner: $.props.owner })),
      Cancelled: ($) => $.evolve({ asking: false }),
      Confirmed: ($) => {
        const { asked, asking, busy } = $.model;
        if (!asking || asked === null || busy !== null) {
          return $.model;
        }
        if (asked === OTHERS) {
          return $.evolve({ asking: false, busy: asked, others: null }).run(
            SignOutOthers.make()
          );
        }
        const row = $.props.rows?.find(({ id }) => id === asked);
        return row
          ? $.evolve({
              asking: false,
              busy: asked,
              failed: false,
              next:
                neighborOf(rowsLeft($.props, $.model) ?? [], asked)?.id ?? null,
            }).run(
              RemoveRow.make({
                current: row.current,
                id: row.id,
                kind: $.props.kind,
              })
            )
          : $.evolve({ asking: false });
      },
      Removed: ($, { id }) => {
        // The row takes the focused button with it.
        const { next } = $.model;
        const gone = $.evolve({
          busy: null,
          removed: (ids) => [...ids, id],
        });
        return next
          ? gone.run(
              HtmlCommand.focus(rowButton.at(next), () => Message.Finished())
            )
          : gone;
      },
      RemovedOthers: ($, { count, hasMore }) =>
        $.evolve({
          busy: null,
          others: { count, result: hasMore ? "more" : "done" },
        }),
      FailedRow: ($) => $.evolve({ busy: null, failed: true }),
      FailedOthers: ($) =>
        $.evolve({ busy: null, others: { count: 0, result: "failed" } }),
      Finished: ($) => $.model,
    },
    view: (h, model) => {
      const { i18n } = h.reads;
      const t = i18n.t("settings.connections");
      const { kind, loadingMore, more, readFailed } = h.props;
      const devices = kind === "devices";
      const rows = rowsLeft(h.props, model);
      const { asked, busy } = model;
      const hasOthers =
        devices && (rows?.some(({ current }) => !current) ?? false);
      const confirm =
        asked === OTHERS
          ? hasOthers && {
              title: t("signOutOthersTitle"),
              description: t("signOutOthersDescription"),
              confirmLabel: t("signOutOthersConfirm"),
            }
          : rows?.find(({ id }) => id === asked)?.confirm;
      return h.div.class("divide-y").children(
        readFailed && readError(h, kind, i18n),
        !(rows || readFailed) &&
          listSkeleton(h, t(devices ? "loadingDevices" : "loadingApps"), 1),
        model.failed &&
          h.p
            .class("text-destructive px-4 py-2.5 text-sm")
            .attr("role", "alert")
            .children(t("updateFailed")),
        rows &&
          rows.length > 0 &&
          h.ul
            .attr("aria-label", t(devices ? "devicesTitle" : "appsTitle"))
            .class("divide-y")
            .children(rows.map((row) => rowView(h, row, { busy, kind }, i18n))),
        rows?.length === 0 &&
          !more &&
          h.p
            .class("text-muted-foreground px-4 py-3 text-[13px] leading-5")
            .children(t(devices ? "noDevices" : "noApps")),
        (hasOthers || (devices && model.others)) &&
          othersView(h, model, hasOthers, i18n),
        more &&
          button(h)
            .class(
              buttonVariants({ variant: "ghost" }),
              "text-muted-foreground h-11 w-full rounded-none"
            )
            .disabled(loadingMore)
            .on("click", Message.ClickedMore())
            .children(
              loadingMore
                ? spinner(h, i18n.t("ui")("loading"))
                : t(devices ? "showMoreDevices" : "showMoreApps")
            ),
        confirm &&
          Confirmation(h, {
            props: {
              ...confirm,
              cancelLabel: i18n.t("common")("cancel"),
              open: model.asking,
            },
            onEmit: {
              Cancel: () => Message.Cancelled(),
              Confirm: () => Message.Confirmed(),
              Closed: () => undefined,
            },
          })
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        RemoveRow.layer,
        SignOutOthers.layer,
        ShowMore.layer,
        ReadList.layer
      )
    )
  );

const listProps = <Item>(
  kind: Kind,
  owner: string,
  { fetchingNextPage, hasNextPage, result }: Pages<readonly Item[]>,
  rowOf: (item: Item) => Row
) => ({
  kind,
  owner,
  loadingMore: fetchingNextPage,
  more: hasNextPage || fetchingNextPage,
  readFailed: AsyncResult.isFailure(result),
  rows: dataOf(result)?.map(rowOf) ?? null,
});

const deviceRow =
  ({ intl, t: translations }: Translations, live: boolean) =>
  (session: DeviceSession): Row => {
    const t = translations("settings.connections");
    const { current, id, lastActiveAt, signedInAt } = session;
    const name = deviceName(session, t);
    // The server can't know the browser's time zone. Until the page is live
    // both write the times in UTC, hidden, so the line wraps as it will.
    const time = (at: number) =>
      formatDate(intl, at, {
        timeStyle: "short",
        timeZone: live ? undefined : "UTC",
      });
    const date = time(signedInAt);
    return {
      id,
      name,
      current,
      hidden: !live,
      mobile:
        MOBILE_SYSTEMS.has(session.agent?.os ?? "") || MOBILE_DEVICE.test(name),
      detail: lastActiveAt
        ? t("signedInLastActive", { date, active: time(lastActiveAt) })
        : t("signedIn", { date }),
      action: t(current ? "signOutCurrentLabel" : "signOutLabel", { name }),
      confirm: {
        title: current ? t("signOutCurrentTitle") : t("signOutTitle", { name }),
        description: current
          ? t("signOutCurrentDescription", { name })
          : t("signOutDescription", { name, date }),
        confirmLabel: t("signOut"),
      },
    };
  };

const appRow =
  ({ intl, t: translations }: Translations) =>
  ({
    connectedAt,
    consentId,
    lastUsedAt,
    name,
  }: V1Result<"listConnections">["items"][number]): Row => {
    const t = translations("settings.connections");
    const connected = t("connected", { date: formatDate(intl, connectedAt) });
    return {
      id: consentId,
      name,
      current: false,
      hidden: false,
      mobile: false,
      detail: lastUsedAt
        ? `${connected} · ${t("lastUsed", { date: formatDate(intl, lastUsedAt) })}`
        : connected,
      action: t("disconnectLabel", { name }),
      confirm: {
        title: t("disconnectTitle", { name }),
        description: t("disconnectDescription", { name }),
        confirmLabel: t("disconnect"),
      },
    };
  };

const byOwner = (
  _model: unknown,
  { owner }: { readonly owner: string }
): string => owner;

const Ticked = Schema.TaggedStruct("Ticked", {});

/** Where the account `owner` is signed in, this device first. */
export const Devices = Html.component({
  name: "Devices",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({ live: Schema.Boolean }),
  message: Ticked,
  reads: {
    i18n: I18n,
    sessions: { provider: Sessions, select: byOwner },
  },
}).make({
  init: () => ({ live: false }),
  update: ($) => $.evolve({ live: true }),
  view: (h, { live }) => {
    const { i18n, sessions } = h.reads;
    const props = listProps(
      "devices",
      h.props.owner,
      sessions,
      deviceRow(i18n, live)
    );
    return settingsList(
      h,
      { id: "devices", title: i18n.t("settings.connections")("devicesTitle") },
      ConnectionList(h, {
        props: {
          ...props,
          rows: props.rows?.toSorted((a, b) => +b.current - +a.current) ?? null,
        },
      })
    );
  },
  subscriptions: () => [clock(() => ({ _tag: "Ticked" as const }))],
});

/** The apps `owner` connected through OAuth, such as Raycast or Claude. */
export const ConnectedApps = Html.component({
  name: "ConnectedApps",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  reads: {
    connections: { provider: Connections, select: byOwner },
    i18n: I18n,
  },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const { connections, i18n } = h.reads;
    return settingsList(
      h,
      {
        id: "connected-apps",
        title: i18n.t("settings.connections")("appsTitle"),
      },
      ConnectionList(h, {
        props: listProps("apps", h.props.owner, connections, appRow(i18n)),
      })
    );
  },
});
