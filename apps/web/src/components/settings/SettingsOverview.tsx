import { useHydrated, useRouter } from "@tanstack/react-router";
import { LOCALE_NAMES } from "@teak/i18n";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { APP_BASE_PATH, SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";
import {
  ArrowDownUp,
  ChevronRight,
  LoaderCircle,
  LogOut,
  Palette,
  Plug,
  ShieldCheck,
  Sparkles,
} from "vadivam";
import { useRunLibraryCommand } from "@/components/providers/LibraryCommandsProvider";
import { useLocalDateFormat } from "@/hooks/useLocalDateFormat";
import { useTheme } from "@/hooks/useTheme";
import { badgeVariants } from "../ui/badge";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import type { ExportState } from "./ExportPanel";
import { SettingsFooter } from "./SettingsFooter";
import { SettingsPageIntro, SettingsStack } from "./SettingsSection";

const EXPORT_DATE_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: "medium" };

const LOADED = "fade-in-0 animate-in duration-300";

const LANGUAGE_NAMES = new Map(
  Object.entries(LOCALE_NAMES).map(([code, names]) => [code, names.native])
);

export interface SettingsOverviewProps {
  accountLoading: boolean;
  apiKeyCount?: number;
  billingEnabled?: boolean;
  cardCount: number;
  deviceCount?: number;
  devicesHaveMore?: boolean;
  email?: string | null;
  exportState?: ExportState | null;
  hasPremium?: boolean;
  inboundEmailEnabled?: boolean | null;
  locale?: string;
  name?: string | null;
  onSignOut: () => void;
  signOutLoading: boolean;
}

const ACTIVE_EXPORT = new Set(["pending", "running"]);

function useSummaries({
  accountLoading,
  apiKeyCount,
  cardCount,
  deviceCount,
  devicesHaveMore,
  exportState,
  hasPremium,
  inboundEmailEnabled,
  locale,
}: SettingsOverviewProps) {
  const t = useTranslations("settings.overview");
  const intlLocale = useIntlLocale();
  const { theme } = useTheme();
  const hydrated = useHydrated();
  const formatDate = useLocalDateFormat(EXPORT_DATE_FORMAT);

  let plan: string | null = null;
  if (!accountLoading) {
    plan = hasPremium
      ? t("planPro", { count: cardCount })
      : t("planFree", {
          count: cardCount.toLocaleString(intlLocale),
          limit: FREE_TIER_LIMIT.toLocaleString(intlLocale),
        });
  }

  const language = LANGUAGE_NAMES.get(locale ?? "en") ?? LOCALE_NAMES.en.native;
  const appearance = hydrated ? t("appearance", { theme, language }) : null;

  const integrations =
    inboundEmailEnabled === undefined || apiKeyCount === undefined
      ? null
      : t("integrations", {
          email: inboundEmailEnabled ? "on" : "off",
          keys: apiKeyCount,
        });

  let security: string | null = null;
  if (deviceCount !== undefined) {
    security = devicesHaveMore
      ? t("devicesMore", { count: deviceCount })
      : t("devices", { count: deviceCount });
  }

  let data: string | null = null;
  if (exportState !== undefined) {
    const job = exportState?.job;
    if (job && ACTIVE_EXPORT.has(job.status)) {
      data = t("exportRunning");
    } else if (job?.downloadUrl) {
      data = t("exportReady");
    } else if (job?.completedAt) {
      data = formatDate
        ? t("exportLast", { date: formatDate(job.completedAt) })
        : null;
    } else {
      data = t("dataIdle");
    }
  }

  return { appearance, data, integrations, plan, security };
}

const sections = {
  plan: [Sparkles, "bg-amber-500"],
  appearance: [Palette, "bg-indigo-500"],
  integrations: [Plug, "bg-emerald-500"],
  security: [ShieldCheck, "bg-blue-500"],
  data: [ArrowDownUp, "bg-cyan-600"],
} as const;

const ids = Object.keys(sections) as (keyof typeof sections)[];
const Section = Schema.Literals(ids);
const Action = Schema.Union([
  Schema.TaggedStruct("SignOut", {}),
  Schema.TaggedStruct("Shortcuts", {}),
  Schema.TaggedStruct("Navigate", { id: Section, upgrade: Schema.Boolean }),
  Schema.TaggedStruct("Preload", { id: Section }),
]);
const Props = Schema.Struct({
  loading: Schema.Boolean,
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  unavailable: Schema.String,
  signedInAs: Schema.String,
  signOut: Schema.String,
  signingOut: Schema.Boolean,
  loadingLabel: Schema.String,
  premium: Schema.Boolean,
  billing: Schema.Boolean,
  plan: Schema.String,
  pro: Schema.String,
  upgrade: Schema.String,
  count: Schema.Number,
  usage: Schema.String,
  usageLabel: Schema.String,
  remaining: Schema.String,
  shortcuts: Schema.String,
  sectionsLabel: Schema.String,
  links: Schema.Array(
    Schema.Struct({
      id: Section,
      label: Schema.String,
      summary: Schema.NullOr(Schema.String),
    })
  ),
});
type H = Html.H<typeof Action.Type>;
type Content = View.Input<typeof Action.Type>;
type Data = typeof Props.Type;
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
    .on("click", { _tag: "SignOut" })
    .children(
      props.signingOut
        ? h.span
            .attrs({ role: "status", "aria-label": props.loadingLabel })
            .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }))
        : Icon(h, LogOut),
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

function anchor(h: H, id: typeof Section.Type, upgrade = false) {
  const preload = { _tag: "Preload", id } as const;
  return h.a
    .attr("href", APP_BASE_PATH + SETTINGS_PATHS[id])
    .on("focus", preload)
    .on("pointerenter", preload)
    .on(
      "click",
      ({ button, ctrl, shift, alt, meta }) =>
        button !== 0 || ctrl || shift || alt || meta
          ? undefined
          : { _tag: "Navigate", id, upgrade },
      { preventDefault: true }
    );
}

function linkRow(
  h: H,
  id: typeof Section.Type,
  label: string,
  summary?: string | null,
  value?: Content
) {
  const [icon, color] = sections[id];
  const tile = h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-7 shrink-0 items-center justify-center rounded-lg text-white",
      color
    )
    .children(Icon(h, icon, { class: "size-4" }));
  return anchor(h, id)
    .class(
      "hover:bg-accent/50 focus-visible:bg-accent/50 flex min-h-12 items-center justify-between gap-4 px-4 py-2.5 transition-colors outline-none"
    )
    .children(
      h.span
        .class("flex min-w-0 flex-1 items-center gap-3")
        .children(
          summary !== undefined && tile,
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
    anchor(h, "plan", true)
      .attr("data-slot", "button")
      .class(buttonVariants({ size: "sm" }), LOADED)
      .children(props.upgrade)
  );
}

function meter(h: H, props: Data) {
  const used = Math.min(props.count, FREE_TIER_LIMIT);
  const percent = Math.round((used / FREE_TIER_LIMIT) * 100);
  return h.div.class(LOADED, "flex items-center gap-3").children(
    h.div
      .attrs({
        role: "progressbar",
        "aria-label": props.usageLabel,
        "aria-valuemin": "0",
        "aria-valuemax": String(FREE_TIER_LIMIT),
        "aria-valuenow": String(used),
        "aria-valuetext": props.usage,
      })
      .class("bg-muted h-1.5 w-20 overflow-hidden rounded-full sm:w-28")
      .children(
        h.div
          .class(
            "h-full rounded-full transition-[width] duration-500",
            percent >= 90 ? "bg-destructive" : "bg-primary"
          )
          .style({ width: `${percent}%` })
      ),
    h.span
      .class("text-muted-foreground text-sm whitespace-nowrap tabular-nums")
      .children(props.usage)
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
      : meter(h, props);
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
    .on("click", { _tag: "Shortcuts" })
    .children(
      h.kbd
        .attr("data-slot", "kbd")
        .class(
          "bg-muted text-muted-foreground pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm border px-1 font-sans text-[11px] leading-none font-medium select-none"
        )
        .children("?")
    );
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

const Overview = Html.component({
  name: "SettingsOverview",
  props: Props,
  model: Schema.Struct({}),
  message: Action,
  events: Action,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div.class("contents").children(
      profile(h, h.props),
      usage(h, h.props),
      h.nav
        .attr("aria-label", h.props.sectionsLabel)
        .class("md:hidden")
        .children(
          h.ul
            .class(GROUP)
            .children(
              h.props.links.map(({ id, label, summary }) =>
                h.li.children(linkRow(h, id, label, summary))
              )
            )
        ),
      shortcuts(h, h.props)
    ),
});

export function SettingsOverview(props: SettingsOverviewProps) {
  const t = useTranslations("settings.overview");
  const nav = useTranslations("settings.nav");
  const content = useTranslations("settings.content");
  const planText = useTranslations("settings.plan");
  const subscription = useTranslations("settings.subscription");
  const ui = useTranslations("ui");
  const shortcutsText = useTranslations("modals.shortcuts");
  const locale = useIntlLocale();
  const summaries = useSummaries(props);
  const runCommand = useRunLibraryCommand();
  const router = useRouter();
  const count = props.cardCount;
  const billing = props.billingEnabled ?? true;
  const data: Data = {
    loading: props.accountLoading,
    name: props.name?.trim() || null,
    email: props.email ?? null,
    unavailable: content("notAvailable"),
    signedInAs: t("signedInAs"),
    signOut: content("signOut"),
    signingOut: props.signOutLoading,
    loadingLabel: ui("loading"),
    premium: props.hasPremium ?? false,
    billing,
    plan: nav("plan"),
    pro: content("pro"),
    upgrade: subscription("title"),
    count,
    usage: props.hasPremium
      ? planText("unlimited", { count })
      : planText("usage", {
          count: count.toLocaleString(locale),
          limit: FREE_TIER_LIMIT.toLocaleString(locale),
        }),
    usageLabel: planText("usageLabel"),
    remaining:
      count >= FREE_TIER_LIMIT
        ? planText("limitReachedShort")
        : planText("remaining", { count: FREE_TIER_LIMIT - count }),
    shortcuts: shortcutsText("title"),
    sectionsLabel: t("sectionsLabel"),
    links: ids
      .filter((id) => billing || id !== "plan")
      .map((id) => ({ id, label: nav(id), summary: summaries[id] })),
  };
  function onEmit(message: typeof Action.Type) {
    switch (message._tag) {
      case "SignOut":
        props.onSignOut();
        break;
      case "Shortcuts":
        // Safari doesn't focus a clicked button. The sheet restores focus on close.
        document.querySelector<HTMLButtonElement>("#shortcuts button")?.focus();
        runCommand("openShortcuts");
        break;
      case "Preload":
        router.preloadRoute({ to: SETTINGS_PATHS[message.id] });
        break;
      case "Navigate":
        if (message.upgrade) {
          captureEvent("upgrade_clicked", { placement: "settings" });
        }
        router.navigate({ to: SETTINGS_PATHS[message.id] });
        break;
      default:
        break;
    }
  }
  return (
    <>
      <SettingsPageIntro title={nav("account")} />
      <SettingsStack>
        <EffectView component={Overview} onEmit={onEmit} props={data} />
        <SettingsFooter />
      </SettingsStack>
    </>
  );
}
