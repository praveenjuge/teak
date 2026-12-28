import { htmlLang } from "@teak/shared/i18n";
import { Schema } from "effect";
import type * as Component from "effect/ui/Component";
import * as Head from "effect/ui/Head";
import * as Html from "effect/ui/html/Html";
import * as HtmlHead from "effect/ui/html/HtmlHead";
import * as Router from "effect/ui/Router";
import type * as Subscription from "effect/ui/Subscription";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { MAIN_CONTENT_ID } from "@/components/app-shell/mainContent";
import { PathPageSkeleton } from "@/components/app-shell/PathPageSkeleton";
import { ShellOverlays } from "@/components/app-shell/ShellOverlays";
import { GlobalFileDropOverlay } from "@/components/feedback/GlobalFileDropOverlay";
import { PageFailed } from "@/components/feedback/PageFailed";
import { AuthNotice } from "@/components/providers/AuthNotice";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import { SidebarPanel } from "@/components/sidebar/SidebarPanel";
import { PageRoute } from "@/lib/appRoutes";
import type { AppServices } from "@/lib/appStore/ui";
import { authGateAtom } from "@/lib/authGate";
import { I18n } from "@/lib/i18n";
import { screenPendingAtom } from "@/lib/screenArrival";
import { Sidebar } from "@/lib/sidebar";
import { SIDEBAR_DEFAULT_WIDTH } from "@/lib/sidebarState";
import {
  isLibraryRoute,
  isSettingsRoute,
  LIBRARY_ROUTES,
  LibraryPage,
  OpenLinkPage,
  routeTitle,
  SETTINGS_ROUTES,
  SettingsPage,
  TagsPage,
} from "./pages";

const Gate = UiAtom.share(authGateAtom, { name: "AuthGate" });
const ScreenPending = UiAtom.share(screenPendingAtom, {
  name: "ScreenPending",
});

/** The frame around a page, for someone who may see it. */
const AppFrame = Html.component({
  name: "AppFrame",
  props: Schema.Struct({
    lang: Schema.String,
    route: PageRoute,
    title: Schema.String,
  }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { gate: Gate, pending: ScreenPending, sidebar: Sidebar },
}).make({
  init: () => null,
  update: () => null,
  head: ({ props }) => [Head.title(props.title), HtmlHead.lang(props.lang)],
  view: (h) => {
    const { route } = h.props;
    const { gate, pending, sidebar } = h.reads;
    const failed = (menuButton: boolean) => (result: Component.Lazy.Result) =>
      result._tag === "Failure"
        ? PageFailed(h, {
            key: "failed",
            props: { boundary: "app", cause: result.cause, menuButton },
          })
        : undefined;
    // A redirect straight on to another site shows nothing until it's slow.
    const standalone = route._tag === "OpenLink";
    const quiet = () => h.div.key("quiet").class("bg-background min-h-dvh");
    if (gate.state === "loading" && standalone) {
      return quiet();
    }
    if (gate.state !== "loading" && gate.state !== "open") {
      return AuthNotice(h, { key: "notice", props: {} });
    }
    if (standalone) {
      return OpenLinkPage(h, {
        key: `open:${route.params.cardId}`,
        fallback: (result) => failed(false)(result) ?? quiet(),
        props: { cardId: route.params.cardId },
      });
    }
    const open = gate.state === "open";
    const skeleton = () => PathPageSkeleton(h, { key: "skeleton", props: {} });
    const orSkeleton = (result: Component.Lazy.Result) =>
      failed(true)(result) ??
      h.div.attr("data-slot", "page-loading").children(skeleton());
    const page = () => {
      if (!open || pending) {
        return skeleton();
      }
      if (isLibraryRoute(route)) {
        const folderId =
          route._tag === "Folder" ? route.params.folderId : undefined;
        const view = LIBRARY_ROUTES[route._tag];
        return LibraryPage(h, {
          key: `library:${folderId ?? view}`,
          fallback: orSkeleton,
          props: { folderId, view },
        });
      }
      if (isSettingsRoute(route)) {
        return SettingsPage(h, {
          key: "settings",
          fallback: orSkeleton,
          props: { section: SETTINGS_ROUTES[route._tag] },
        });
      }
      return TagsPage(h, { key: "tags", fallback: orSkeleton, props: {} });
    };
    return h.div.class("contents").children(
      open && GlobalFileDropOverlay(h, { key: "drop", props: {} }),
      h.div
        .key("frame")
        .attrs({
          "data-resizing": sidebar?.isResizing ? "true" : undefined,
          "data-slot": "sidebar-wrapper",
        })
        .class("group/sidebar-wrapper flex min-h-svh w-full")
        .style({
          "--sidebar-width": `${sidebar?.width ?? SIDEBAR_DEFAULT_WIDTH}px`,
          "--sidebar-width-icon": "3rem",
        })
        .children(
          open && ShellOverlays(h, { key: "overlays", props: {} }),
          open
            ? AppSidebar(h, { key: "sidebar", props: {} })
            : SidebarPanel(h, { key: "panel", props: { add: null } }),
          h.main
            .key("main")
            .attrs({ "data-slot": "sidebar-inset", id: MAIN_CONTENT_ID })
            .class(
              "bg-background relative mr-(--teak-content-right) flex w-full min-w-0 flex-1 flex-col outline-none"
            )
            .children(
              h.div
                .attr("data-slot", open ? undefined : "page-loading")
                .class("mx-auto w-full max-w-7xl px-4 pb-10")
                .children(page())
            )
        )
    );
  },
});

const Message = UiSchema.TaggedEnum({ Moved: { route: PageRoute } });
type Message = typeof Message.Type;

// Names every service the app needs: from this and the frame's apart,
// TypeScript works out `any`, and a missing one would go unseen.
const moves = (
  from: PageRoute
): Subscription.Subscription<Message, AppServices | Router.Router> =>
  Router.subscription(PageRoute, from, (route) => Message.Moved({ route }));

/** The app: which page the address shows, and that page's name for its tab. */
export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: PageRoute }),
  model: Schema.Struct({ route: PageRoute }),
  message: Message,
  reads: { i18n: I18n },
}).make({
  init: ($) => ({ route: $.props.route }),
  update: ($, { route }) => $.set({ route }),
  subscriptions: ({ model }) => [moves(model.route)],
  view: (h, { route }) => {
    const { i18n } = h.reads;
    return AppFrame(h, {
      props: {
        lang: htmlLang(i18n.locale),
        route,
        title: routeTitle(route, i18n),
      },
    });
  },
});
