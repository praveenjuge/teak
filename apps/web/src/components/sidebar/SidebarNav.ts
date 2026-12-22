import { APP_BASE_PATH, TAGS_PATH } from "@teak/shared/webRoutes";
import { Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import type * as View from "effect/ui/View";
import { type IconNode, PanelLeft, Plus } from "vadivam";
import { LogoMark } from "@/components/ui/brand";
import { Icon } from "@/components/ui/Icon";
import {
  sidebarGroup,
  sidebarMenu,
  sidebarMenuItem,
} from "@/components/ui/sidebarParts";
import { sidebarMenuButtonVariants } from "@/components/ui/sidebarStyles";
import { GO_TO, type GoToTarget, goToKeys } from "@/lib/appCommands";
import { onApple } from "@/lib/applePlatform";
import { folderIdForPath } from "@/lib/folders";
import { I18n } from "@/lib/i18n";
import { ariaKeyShortcut, platformKey } from "@/lib/keyboardShortcuts";
import {
  type LibraryView,
  libraryViewForPath,
  libraryViewLabel,
} from "@/lib/libraryViews";
import {
  Navigate,
  navigationCommands,
  Pathname,
  Preload,
} from "@/lib/navigation";
import { listen, observeResize } from "@/lib/scoped";
import { isSettingsPath } from "@/lib/settingsSections";
import {
  CloseSidebarDrawer,
  Sidebar,
  sidebarCommands,
  ToggleSidebar,
} from "@/lib/sidebar";
import { FolderTree, FolderTreeSkeleton } from "./FolderTree";

const TOGGLE_KEYS = ["Mod", "B"];
const PRIMARY_VIEWS = ["all", "favorites"] as const;
const SECONDARY_VIEWS = ["archive", "trash"] as const;
const TIP_DELAY_MS = 300;

const NewActions = Component.lazy("NewMenu", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("../forms/NewActions")),
      (module) => module.NewActions
    )
  )
);
const TipPopup = Component.lazy("SidebarTip", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("../shortcuts/shortcutTipView")),
      (module) => module.ShortcutTipView
    )
  )
);

export const SidebarNavProps = Schema.Struct({
  /** What New can do. Null while the app is loading. */
  add: Schema.NullOr(
    Schema.Struct({
      canStartRecording: Schema.Boolean,
      isUploading: Schema.Boolean,
      newNote: Schema.Boolean,
    })
  ),
});

/** What the sidebar asks of the page, shared by the components that pass it on. */
export const sidebarRequests = {
  PickedNew: {
    value: Schema.Literals(["newNote", "uploadFiles", "recordAudio"]),
  },
  RequestedDialog: {
    focusQuery: Schema.Boolean,
    id: Schema.NullOr(Schema.String),
  },
};
export const SidebarNavEvent = UiSchema.TaggedEnum(sidebarRequests);

const Tip = Schema.Struct({
  keys: Schema.Array(Schema.String),
  label: Schema.String,
  row: Schema.String,
  sequence: Schema.Boolean,
});
const Message = UiSchema.TaggedEnum({
  OnApple: {},
  Followed: { to: Schema.String },
  /** The pointer or keyboard is on a button: load its page, and name it. */
  Pointed: { tip: Schema.NullOr(Tip), to: Schema.NullOr(Schema.String) },
  TipDue: { row: Schema.String },
  Left: {},
  Toggled: {},
  PressedNew: {},
  ...sidebarRequests,
});

const WaitForTip = Command.make(
  "WaitForSidebarTip",
  { args: { row: Schema.String } },
  ({ row }) => Effect.as(Effect.sleep(TIP_DELAY_MS), Message.TipDue({ row }))
);

/** Fades the edge of the list that has more to scroll to. */
const fadeEdges = Mount.make(
  "FadeSidebarEdges",
  {},
  (element: HTMLDivElement) =>
    Effect.gen(function* () {
      const measure = () => {
        element.toggleAttribute("data-overflow-top", element.scrollTop > 1);
        element.toggleAttribute(
          "data-overflow-bottom",
          element.scrollTop + element.clientHeight < element.scrollHeight - 1
        );
      };
      yield* listen(element, "scroll", measure);
      if (typeof ResizeObserver !== "undefined") {
        yield* Effect.forEach(
          [element, ...element.children],
          (watched) => observeResize(watched, measure),
          { discard: true }
        );
      }
      measure();
      return yield* Effect.never;
    })
);

const rowId = (id: string) => `sidebar-${id}`;

/** What the sidebar holds, in the panel beside the page or in the drawer. */
export const SidebarNav = Html.component({
  name: "SidebarNav",
  props: SidebarNavProps,
  model: Schema.Struct({
    apple: Schema.Boolean,
    newLoaded: Schema.Boolean,
    tip: Schema.NullOr(Tip),
    tipOpen: Schema.Boolean,
  }),
  message: Message,
  events: SidebarNavEvent,
  reads: { i18n: I18n, pathname: Pathname, sidebar: Sidebar },
})
  .make({
    init: () => ({ apple: false, newLoaded: false, tip: null, tipOpen: false }),
    subscriptions: () => [onApple(Message.OnApple())],
    update: {
      OnApple: ($) => $.evolve({ apple: true }),
      Followed: ($, { to }) => {
        const next = $.evolve({ tipOpen: false }).run(Navigate.make({ to }));
        return $.reads.sidebar?.isMobile
          ? next.run(CloseSidebarDrawer.make({}))
          : next;
      },
      Pointed: ($, { tip, to }) => {
        const { sidebar } = $.reads;
        const collapsed = sidebar && !(sidebar.open || sidebar.isMobile);
        // The rows show their names themselves, except as icons.
        const names = tip && (tip.row === "toggle" || collapsed) ? tip : null;
        const now = names !== null && names.row !== "toggle";
        const next = $.evolve({ tip: names ?? $.model.tip, tipOpen: now });
        const waiting =
          names && !now ? next.run(WaitForTip.make({ row: names.row })) : next;
        return to === null ? waiting : waiting.run(Preload.make({ to }));
      },
      TipDue: ($, { row }) =>
        $.model.tip?.row === row ? $.evolve({ tipOpen: true }) : $.model,
      Left: ($) =>
        $.model.tipOpen
          ? $.evolve({ tipOpen: false })
          : $.evolve({ tip: null }),
      Toggled: ($) =>
        $.evolve({ tip: null, tipOpen: false }).run(ToggleSidebar.make({})),
      PressedNew: ($) => $.evolve({ newLoaded: true, tipOpen: false }),
      PickedNew: ($, event) => {
        const next = $.emit(SidebarNavEvent.PickedNew(event));
        // The composer is on the page behind the drawer.
        return event.value === "newNote" && $.reads.sidebar?.isMobile
          ? next.run(CloseSidebarDrawer.make({}))
          : next;
      },
      RequestedDialog: ($, event) =>
        $.emit(SidebarNavEvent.RequestedDialog(event)),
    },
    view: (h, { apple, newLoaded, tip, tipOpen }) => {
      const { i18n, pathname, sidebar } = h.reads;
      const { add } = h.props;
      const t = i18n.t("sidebar.nav");
      const tViews = i18n.t("lib.libraryViews");
      const mobile = sidebar?.isMobile ?? false;
      const open = sidebar?.open ?? true;
      const activeView = libraryViewForPath(pathname);

      const item = (options: {
        readonly active?: boolean;
        readonly className?: string;
        readonly content: View.Children<typeof Message.Type, never>;
        readonly keys?: readonly string[];
        readonly label: string;
        readonly named?: boolean;
        readonly row: string;
        readonly to: string;
      }) => {
        const { active, label, row, to } = options;
        const pointed = (show: boolean) =>
          Message.Pointed({
            tip: show
              ? { keys: options.keys ?? [], label, row, sequence: true }
              : null,
            to,
          });
        return sidebarMenuItem(h)
          .key(row)
          .children(
            h.a
              .attrs({
                "aria-current": active ? "page" : undefined,
                "aria-label": options.named ? label : undefined,
                // The drawer opens with the focus on the page it's on.
                autofocus: mobile && active ? "" : undefined,
                "data-active": active ? "true" : "false",
                "data-sidebar": "menu-button",
                "data-size": "default",
                "data-slot": "sidebar-menu-button",
                href: APP_BASE_PATH + to,
                id: rowId(row),
              })
              .class(
                sidebarMenuButtonVariants({ className: options.className })
              )
              .on("focus", ({ focusVisible }) => pointed(focusVisible))
              .on("pointerenter", ({ pointerType }) =>
                pointed(pointerType !== "touch")
              )
              .on("pointerleave", Message.Left())
              .on("blur", Message.Left())
              .on(
                "click",
                ({ alt, button, ctrl, meta, shift }) =>
                  button !== 0 || ctrl || shift || alt || meta
                    ? undefined
                    : Message.Followed({ to }),
                { preventDefault: true }
              )
              .children(...options.content)
          );
      };
      const goTo = (
        target: GoToTarget,
        label: string,
        active: boolean,
        named = false
      ) => {
        const { href, icon }: { href: string; icon: IconNode } = GO_TO[target];
        return item({
          active,
          content: [Icon(h, icon), h.span.children(label)],
          keys: goToKeys(target),
          label,
          named,
          row: target,
          to: href,
        });
      };
      const view = (target: LibraryView) =>
        goTo(target, libraryViewLabel(target, tViews), activeView === target);

      const newLabel = i18n.t("forms.addCardActions")("new");
      const namesNew = (show: boolean) =>
        Message.Pointed({
          tip: show
            ? { keys: [], label: newLabel, row: "new", sequence: false }
            : null,
          to: null,
        });
      const newButton = () =>
        h.button
          .attrs({
            "aria-expanded": "false",
            "aria-haspopup": "menu",
            "data-active": "false",
            "data-sidebar": "menu-button",
            "data-size": "default",
            "data-slot": "sidebar-menu-button",
            "aria-label": newLabel,
            disabled: add === null ? "" : undefined,
            type: "button",
          })
          .class(sidebarMenuButtonVariants())
          .on("click", Message.PressedNew())
          .on(
            "keydown",
            ({ key }) =>
              key === "ArrowDown" || key === "ArrowUp"
                ? Message.PressedNew()
                : undefined,
            { preventDefault: true }
          )
          .on("focus", ({ focusVisible }) => namesNew(focusVisible))
          .on("pointerenter", ({ pointerType }) =>
            namesNew(pointerType !== "touch")
          )
          .on("pointerleave", Message.Left())
          .on("blur", Message.Left())
          .children(Icon(h, Plus), h.span.children(newLabel));

      const toggleLabel = open ? t("collapse") : t("keepOpen");
      const namesToggle = (show: boolean) =>
        Message.Pointed({
          tip: show
            ? {
                keys: TOGGLE_KEYS,
                label: toggleLabel,
                row: "toggle",
                sequence: false,
              }
            : null,
          to: null,
        });

      return h.nav
        .attrs({
          "aria-label": i18n.t("ui")("menu"),
          "data-sidebar": "sidebar",
          "data-slot": "sidebar-inner",
        })
        .class("bg-sidebar flex h-full w-full flex-col")
        .children(
          h.div
            .attrs({ "data-sidebar": "header", "data-slot": "sidebar-header" })
            .class(
              "flex h-13 flex-row items-center gap-0.5 px-2 py-0 group-data-[collapsible=icon]:h-auto group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:justify-start group-data-[collapsible=icon]:pt-2.5 group-data-[collapsible=icon]:pb-0"
            )
            .children(
              sidebarMenu(h)
                .class("w-auto")
                .children(
                  item({
                    className:
                      "h-8 w-auto px-[7px] group-data-[collapsible=icon]:h-8! group-data-[collapsible=icon]:px-[7px]! hover:bg-transparent active:bg-transparent [&>svg]:size-[18px] [&>svg]:opacity-100",
                    content: [LogoMark(h)],
                    label: t("home"),
                    named: true,
                    row: "home",
                    to: GO_TO.all.href,
                  })
                ),
              h.span.class("flex-1 group-data-[collapsible=icon]:hidden"),
              h.button
                .attrs({
                  "aria-expanded": open ? "true" : "false",
                  "aria-keyshortcuts": ariaKeyShortcut(TOGGLE_KEYS, apple),
                  "aria-label": toggleLabel,
                  "data-sidebar": "collapse",
                  id: rowId("toggle"),
                  type: "button",
                })
                .class(
                  "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent flex size-8 shrink-0 items-center justify-center rounded-md outline-hidden transition-colors focus-visible:ring-2 max-md:hidden [&>svg]:opacity-60 [&>svg]:transition-opacity hover:[&>svg]:opacity-100"
                )
                .on("click", Message.Toggled())
                .on("focus", ({ focusVisible }) => namesToggle(focusVisible))
                .on("pointerenter", ({ pointerType }) =>
                  namesToggle(pointerType !== "touch")
                )
                .on("pointerleave", Message.Left())
                .on("blur", Message.Left())
                .children(Icon(h, PanelLeft, { class: "size-4" }))
            ),
          h.div
            .attrs({
              "data-sidebar": "content",
              "data-slot": "sidebar-content",
            })
            .class(
              "flex min-h-0 flex-1 flex-col gap-1 overflow-auto overscroll-contain group-data-[collapsible=icon]:overflow-hidden",
              "data-[overflow-bottom]:mask-b-from-[calc(100%-1.5rem)] data-[overflow-top]:mask-t-from-[calc(100%-1.5rem)]"
            )
            .onMount(fadeEdges())
            .children(
              sidebarGroup(h).children(
                sidebarMenu(h).children(
                  sidebarMenuItem(h)
                    .key("new")
                    .attr("id", rowId("new"))
                    .children(
                      add && newLoaded
                        ? NewActions(h, {
                            key: "new",
                            props: {
                              add,
                              className: "data-popup-open:bg-sidebar-accent",
                              phone: false,
                            },
                            onEmit: {
                              Picked: (event) => Message.PickedNew(event),
                              Pointed: ({ show }) =>
                                show ? namesNew(true) : Message.Left(),
                            },
                            fallback: newButton,
                          })
                        : newButton()
                    ),
                  PRIMARY_VIEWS.map(view),
                  goTo("tags", t("tags"), pathname === TAGS_PATH)
                )
              ),
              add
                ? FolderTree(h, {
                    key: "folders",
                    props: { activeFolderId: folderIdForPath(pathname) },
                    onEmit: {
                      RequestedDialog: (event) =>
                        Message.RequestedDialog(event),
                    },
                  })
                : FolderTreeSkeleton(h, { key: "folders", props: {} })
            ),
          // Outside the scrolling content, so a long folder list never hides
          // these, in the collapsed rail too.
          h.div
            .attrs({ "data-sidebar": "footer", "data-slot": "sidebar-footer" })
            .class("flex flex-col gap-2 p-2")
            .children(
              sidebarMenu(h).children(
                SECONDARY_VIEWS.map(view),
                goTo("settings", t("settings"), isSettingsPath(pathname), true)
              )
            ),
          tip &&
            TipPopup(h, {
              key: "tip",
              props: {
                anchor: rowId(tip.row),
                keys: tip.keys.map((key) => platformKey(key, apple)),
                label: tip.row === "home" ? "Teak" : tip.label,
                open: tipOpen,
                sequence: tip.sequence,
                side: tip.row === "toggle" ? "bottom" : "right",
              },
              onEmit: { Close: () => Message.Left() },
            })
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(navigationCommands, sidebarCommands)));
