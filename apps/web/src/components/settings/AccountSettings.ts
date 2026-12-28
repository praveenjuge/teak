import type { V1Result } from "@teak/api/operations";
import { LOCALE_NAMES } from "@teak/shared/i18n";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { SETTINGS_PATHS } from "@teak/shared/web/webRoutes";
import { Cause, Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as UiSchema from "effect/ui/UiSchema";
import type * as View from "effect/ui/View";
import { ChevronRight, LogOut } from "vadivam";
import { v1PageItems } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { detached, type Pages, sharePages } from "@/lib/appStore/ui";
import { clock } from "@/lib/clock";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import {
  follow,
  link,
  linkMessages,
  Navigate,
  navigationCommands,
} from "@/lib/navigation";
import { accountQueries } from "@/lib/queries/account";
import { OpenShortcuts } from "@/lib/shortcutsList";
import { signOut } from "@/lib/sign-out-client";
import type { ThemePreference } from "@/lib/theme";
import { PickedTheme } from "@/lib/themeCommand";
import { failedRead, LoadFailed } from "../feedback/LoadFailed";
import { badgeVariants } from "../ui/badge";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";
import { kbd, spinner } from "../ui/parts";
import { toast } from "../ui/toast";
import { ApiKeys } from "./ApiKeysSection";
import { Account, Billing } from "./account";
import { EmailSaving } from "./EmailSection";
import { LatestExport } from "./ExportSection";
import { usageMeter } from "./PlanOption";
import { settingsFooter } from "./settingsFooter";
import { ids, type Section, sectionTile } from "./settingsLinks";
import { settingsPage } from "./settingsView";
import "@/lib/settingsEnglish";

const LOADED = "fade-in animate-in duration-300";
const ACTIVE_EXPORT = new Set(["pending", "running"]);

const Sessions = sharePages("AccountSessions", {
  ...accountQueries.sessions(),
  select: v1PageItems<V1Result<"listSessions">["items"][number]>,
});

const Message = UiSchema.TaggedEnum({
  ...linkMessages,
  ClickedShortcuts: {},
  ClickedSignOut: {},
  ClickedUpgrade: {},
  Finished: {},
  FocusedShortcuts: {},
  Ticked: {},
});

class SignOut extends Command.Service<SignOut>()("settings/SignOut", {
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      currentTranslations,
      (words) => () =>
        // Leaving the page mustn't leave the session half ended.
        detached(signOut).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              captureClientException(error, { operation: "auth.sign_out" });
              toast.error(words().t("hooks.settings")("signOutFailed"));
            })
          ),
          Effect.as(Message.Finished())
        )
    )
  );
}

class ReportUpgradeClick extends Command.Service<ReportUpgradeClick>()(
  "settings/ReportUpgradeClick",
  {}
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() =>
      captureEvent("upgrade_clicked", { placement: "settings" })
    )
  );
}

const shortcutsButton = Html.ref("Shortcuts", "button");

interface Data {
  readonly billing: boolean;
  readonly count: number;
  readonly email: string | null;
  readonly links: readonly {
    readonly id: Section;
    readonly label: string;
    readonly summary: string | null;
  }[];
  readonly loading: boolean;
  readonly loadingLabel: string;
  readonly name: string | null;
  readonly plan: string;
  readonly premium: boolean;
  readonly pro: string;
  readonly remaining: string;
  readonly sectionsLabel: string;
  readonly shortcuts: string;
  readonly signedInAs: string;
  readonly signingOut: boolean;
  readonly signOut: string;
  readonly unavailable: string;
  readonly upgrade: string;
  readonly usage: string;
  readonly usageLabel: string;
}
type H = Html.H<typeof Message.Type>;
type Content = View.Input<typeof Message.Type>;
const GROUP = "bg-card divide-y overflow-hidden rounded-xl border";
const LABEL = "text-sm leading-5 font-normal";

function skeleton(h: H, size: string) {
  return h.span
    .attrs({ "aria-hidden": "true", "data-slot": "setting-value-skeleton" })
    .class("bg-muted fallback:h-4 mx-0 block animate-pulse rounded-full", size);
}

function row(
  h: H,
  label: Content,
  action: Content,
  description?: Content,
  labelId?: string
) {
  const heading = labelId ? h.h3.attr("id", labelId) : h.div;
  return h.div
    .attr("data-slot", "settings-row")
    .class(
      "flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-1 basis-24 items-center gap-3")
        .children(
          h.div
            .class("min-w-0 flex-1")
            .children(
              heading.class(LABEL).children(label),
              description &&
                h.div
                  .class("text-muted-foreground text-[13px] leading-5")
                  .children(description)
            )
        ),
      h.div
        .class("flex max-w-full shrink-0 flex-wrap items-center gap-2")
        .children(action)
    );
}

function emailAddress(h: H, props: Data) {
  const email = props.email;
  if (!email) {
    return h.span.children(props.unavailable);
  }
  // Wrap only before @, truncating overly long parts independently.
  const at = email.lastIndexOf("@");
  const part = (text: string) =>
    h.span
      .class("inline-block max-w-full truncate whitespace-nowrap align-bottom")
      .children(text);
  return h.span
    .attr("title", email)
    .children(
      part(at > 0 ? email.slice(0, at) : email),
      at > 0 && h.wbr,
      at > 0 && part(email.slice(at))
    );
}

function profile(h: H, props: Data) {
  let label: Content = skeleton(h, "w-40");
  let description: Content = skeleton(h, "mt-1.5 w-56");
  if (!props.loading) {
    label = h.span
      .class(LOADED, props.name && "[overflow-wrap:anywhere]")
      .children(props.name ?? emailAddress(h, props));
    description =
      props.name && h.span.class(LOADED).children(emailAddress(h, props));
  }
  const button = h.button
    .attrs({ "data-slot": "button", type: "button" })
    .disabled(props.signingOut)
    .class(buttonVariants({ size: "sm", variant: "outline" }))
    .on("click", Message.ClickedSignOut())
    .children(
      props.signingOut ? spinner(h, props.loadingLabel) : Icon(h, LogOut),
      props.signOut
    );
  return h.section
    .attrs({ id: "profile", "aria-label": props.signedInAs })
    .class("scroll-mt-20")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class(GROUP)
        .children(row(h, label, button, description))
    );
}

function linkRow(
  h: H,
  id: Section,
  label: string,
  summary?: string | null,
  value?: Content
) {
  return link(h, SETTINGS_PATHS[id])
    .class(
      "hover:bg-accent/50 focus-visible:bg-accent/50 flex min-h-12 items-center justify-between gap-4 px-4 py-2.5 transition-colors outline-none"
    )
    .children(
      h.span
        .class("flex min-w-0 flex-1 items-center gap-3")
        .children(
          summary !== undefined && sectionTile(h, id),
          h.span
            .class("min-w-0 flex-1")
            .children(
              h.span.class("block text-sm leading-5").children(label),
              summary !== undefined &&
                h.span
                  .class(
                    "text-muted-foreground block text-[13px] leading-5 break-words"
                  )
                  .children(summary ?? skeleton(h, "mt-1.5 w-28"))
            )
        ),
      " ",
      h.span
        .class(
          "text-muted-foreground flex shrink-0 items-center gap-1.5 text-sm"
        )
        .children(value, Icon(h, ChevronRight, { class: "size-4 opacity-70" }))
    );
}

function plan(h: H, props: Data) {
  if (props.loading) {
    return row(h, props.plan, skeleton(h, "w-24"));
  }
  if (props.premium) {
    const badge = h.span
      .attr("data-slot", "badge")
      .class(badgeVariants(), LOADED)
      .children(props.pro);
    return props.billing
      ? linkRow(h, "plan", props.plan, undefined, badge)
      : row(h, props.plan, badge);
  }
  return row(
    h,
    props.plan,
    link(h, SETTINGS_PATHS.plan, Message.ClickedUpgrade())
      .attr("data-slot", "button")
      .class(buttonVariants({ size: "sm" }), LOADED)
      .children(props.upgrade)
  );
}

function usage(h: H, props: Data) {
  let action: Content = h.span
    .attr("aria-hidden", "true")
    .class("flex items-center gap-3")
    .children(skeleton(h, "h-1.5 w-24"), skeleton(h, "w-24"));
  let description: Content = skeleton(h, "my-0.5 w-20");
  if (!props.loading) {
    action = props.premium
      ? h.span
          .class(LOADED, "text-muted-foreground text-sm")
          .children(props.usage)
      : h.div.class(LOADED).children(usageMeter(h, props));
    description =
      !props.premium &&
      h.span
        .class(props.count >= FREE_TIER_LIMIT && "text-destructive")
        .children(props.remaining);
  }
  return h.section
    .attrs({ id: "usage", "aria-labelledby": "usage-title" })
    .class("scroll-mt-20")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class(GROUP)
        .children(
          plan(h, props),
          row(h, props.usageLabel, action, description, "usage-title")
        )
    );
}

function shortcuts(h: H, props: Data) {
  const button = h.button
    .attrs({
      "aria-label": props.shortcuts,
      type: "button",
      "data-slot": "button",
    })
    .class(buttonVariants({ size: "sm", variant: "ghost" }))
    .ref(shortcutsButton)
    .on("click", Message.ClickedShortcuts())
    .children(kbd(h, "?"));
  return h.section
    .attrs({
      id: "shortcuts",
      "aria-labelledby": "shortcuts-title",
      "data-slot": "settings-section",
    })
    .class("scroll-mt-20 max-md:hidden")
    .children(
      h.div
        .attr("data-slot", "settings-group")
        .class(GROUP)
        .children(row(h, props.shortcuts, button, null, "shortcuts-title"))
    );
}

const exportSummary = (
  latest: V1Result<"getLatestExport"> | undefined,
  live: boolean,
  { intl, t: translations }: Translations
) => {
  const t = translations("settings.overview");
  if (!latest) {
    return null;
  }
  const { job } = latest;
  if (job && ACTIVE_EXPORT.has(job.status)) {
    return t("exportRunning");
  }
  if (job?.downloadUrl) {
    return t("exportReady");
  }
  if (!job?.completedAt) {
    return t("dataIdle");
  }
  // The server can't know the browser's time zone.
  return live
    ? t("exportLast", {
        date: new Intl.DateTimeFormat(intl, { dateStyle: "medium" }).format(
          job.completedAt
        ),
      })
    : null;
};

interface Answers {
  readonly account: V1Result<"getMe">["data"] | null | undefined;
  readonly email: V1Result<"getEmailSaving"> | null | undefined;
  readonly keys: readonly unknown[] | undefined;
  readonly latestExport: V1Result<"getLatestExport"> | undefined;
  readonly live: boolean;
  readonly sessions: Pages<readonly unknown[]>;
  readonly theme: ThemePreference;
}

/** What each page's link says under its name, null while it loads. */
const summaries = (
  { account, email, keys, latestExport, live, sessions, theme }: Answers,
  i18n: Translations
): Record<Section, string | null> => {
  const t = i18n.t("settings.overview");
  const count = account?.cardCount ?? 0;
  const free = () =>
    t("planFree", {
      count: count.toLocaleString(i18n.intl),
      limit: FREE_TIER_LIMIT.toLocaleString(i18n.intl),
    });
  const plan = () =>
    account?.plan === "pro" ? t("planPro", { count }) : free();
  const language =
    Object.entries(LOCALE_NAMES).find(([code]) => code === i18n.locale)?.[1] ??
    LOCALE_NAMES.en;
  const devices = dataOf(sessions.result)?.length;
  return {
    plan: account === undefined ? null : plan(),
    appearance: live
      ? t("appearance", { theme, language: language.native })
      : null,
    integrations:
      email === undefined || keys === undefined
        ? null
        : t("integrations", {
            email: email?.enabled ? "on" : "off",
            keys: keys.length,
          }),
    security:
      devices === undefined
        ? null
        : t(sessions.hasNextPage ? "devicesMore" : "devices", {
            count: devices,
          }),
    data: exportSummary(latestExport, live, i18n),
  };
};

const dataFrom = (
  answers: Answers,
  { billing, signingOut }: { billing: boolean; signingOut: boolean },
  i18n: Translations
): Data => {
  const { account } = answers;
  const t = i18n.t("settings.overview");
  const nav = i18n.t("settings.nav");
  const content = i18n.t("settings.content");
  const plan = i18n.t("settings.plan");
  const count = account?.cardCount ?? 0;
  const premium = account?.plan === "pro";
  const summary = summaries(answers, i18n);
  return {
    billing,
    count,
    email: account?.email ?? null,
    links: ids
      .filter((id) => billing || id !== "plan")
      .map((id) => ({ id, label: nav(id), summary: summary[id] })),
    loading: account === undefined,
    loadingLabel: i18n.t("ui")("loading"),
    name: account?.name?.trim() || null,
    plan: nav("plan"),
    premium,
    pro: content("pro"),
    remaining:
      count >= FREE_TIER_LIMIT
        ? plan("limitReachedShort")
        : plan("remaining", { count: FREE_TIER_LIMIT - count }),
    sectionsLabel: t("sectionsLabel"),
    shortcuts: i18n.t("modals.shortcuts")("title"),
    signedInAs: t("signedInAs"),
    signingOut,
    signOut: content("signOut"),
    unavailable: content("notAvailable"),
    upgrade: i18n.t("settings.subscription")("title"),
    usage: premium
      ? plan("unlimited", { count })
      : plan("usage", {
          count: count.toLocaleString(i18n.intl),
          limit: FREE_TIER_LIMIT.toLocaleString(i18n.intl),
        }),
    usageLabel: plan("usageLabel"),
  };
};

/** The Account page: who is signed in, their plan, and the other pages. */
export const AccountSettings = Html.component({
  name: "AccountSettings",
  /** `live` once the browser's theme and time zone can show. */
  model: Schema.Struct({ live: Schema.Boolean, signingOut: Schema.Boolean }),
  message: Message,
  reads: {
    account: Account,
    billing: Billing,
    email: EmailSaving,
    i18n: I18n,
    keys: ApiKeys,
    latestExport: LatestExport,
    sessions: Sessions,
    theme: PickedTheme,
  },
})
  .make({
    init: () => ({ live: false, signingOut: false }),
    update: {
      Approached: ($, message) => $.run(follow(message)),
      Followed: ($, message) => $.run(follow(message)),
      ClickedUpgrade: ($) =>
        $.run(ReportUpgradeClick.make()).run(
          Navigate.make({ to: SETTINGS_PATHS.plan })
        ),
      ClickedSignOut: ($) =>
        $.model.signingOut
          ? $.model
          : $.evolve({ signingOut: true }).run(SignOut.make()),
      // Safari doesn't focus a clicked button, and the shortcuts give focus
      // back to what had it.
      ClickedShortcuts: ($) =>
        $.run(
          HtmlCommand.focus(shortcutsButton, () => Message.FocusedShortcuts())
        ),
      FocusedShortcuts: ($) => $.run(OpenShortcuts.make()),
      Finished: ($) => $.evolve({ signingOut: false }),
      Ticked: ($) => $.evolve({ live: true }),
    },
    view: (h, { live, signingOut }) => {
      const { i18n, sessions, theme, ...reads } = h.reads;
      const failed = failedRead(
        reads.account,
        reads.email,
        reads.keys,
        reads.latestExport
      );
      if (failed) {
        return LoadFailed(h, {
          props: { boundary: "settings", error: Cause.squash(failed.cause) },
        });
      }
      const data = dataFrom(
        {
          account: dataOf(reads.account),
          email: dataOf(reads.email),
          keys: dataOf(reads.keys),
          latestExport: dataOf(reads.latestExport),
          live,
          sessions,
          theme,
        },
        { billing: dataOf(reads.billing)?.enabled ?? true, signingOut },
        i18n
      );
      return settingsPage(
        h,
        i18n.t("settings.nav")("account"),
        profile(h, data),
        usage(h, data),
        h.nav
          .attr("aria-label", data.sectionsLabel)
          .class("md:hidden")
          .children(
            h.ul
              .class(GROUP)
              .children(
                data.links.map(({ id, label, summary }) =>
                  h.li.children(linkRow(h, id, label, summary))
                )
              )
          ),
        shortcuts(h, data),
        settingsFooter(h, i18n)
      );
    },
    subscriptions: () => [clock(() => Message.Ticked())],
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        navigationCommands,
        OpenShortcuts.layer,
        ReportUpgradeClick.layer,
        SignOut.layer
      )
    )
  );
