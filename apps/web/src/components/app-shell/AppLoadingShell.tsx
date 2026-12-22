import { useLocation } from "@tanstack/react-router";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { PanelLeft, Search } from "vadivam";
import { CardsGridSkeleton } from "@/components/feedback/CardSkeleton";
import { searchFieldClassName } from "@/components/search/SearchBar";
import { LogoMark } from "@/components/ui/brand";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { isSettingsPath } from "@/lib/settingsSections";
import { SettingsPageSkeleton } from "../settings/SettingsPageSkeleton";

const NAV_ROWS = 6;

const skeleton = <M,>(h: Html.H<M>, className: string) =>
  h.div
    .attr("data-slot", "skeleton")
    .class("bg-accent fallback:rounded-md animate-pulse", className);

// The root layout's head script sets the width and the collapsed state from
// the sidebar cookies, which the static shell can't read.
const LoadingSidebar = Html.component({
  name: "LoadingSidebar",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .attr("aria-hidden", "true")
      .class(
        "bg-sidebar sticky top-0 hidden h-svh w-(--app-loading-sidebar-width,224px) shrink-0 flex-col border-r px-2 md:flex [[data-sidebar-collapsed]_&]:w-12"
      )
      .children(
        h.div
          .class(
            "flex h-13 items-center px-[7px] [&>svg]:size-[18px] [[data-sidebar-collapsed]_&]:h-auto [[data-sidebar-collapsed]_&]:pt-2.5"
          )
          .children(LogoMark(h)),
        h.div
          .class("space-y-1 pt-2 [[data-sidebar-collapsed]_&]:pt-4")
          .children(
            Array.from({ length: NAV_ROWS }, () =>
              h.div
                .class("flex h-8 items-center gap-2 px-[9px]")
                .children(
                  skeleton(h, "size-3.5 shrink-0 rounded"),
                  skeleton(h, "h-3 w-20 [[data-sidebar-collapsed]_&]:hidden")
                )
            )
          )
      ),
});

const LibraryHeader = Html.component({
  name: "LoadingLibraryHeader",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .attr("aria-hidden", "true")
      .class(
        "-mx-4 mb-3 flex h-13 items-center gap-2 px-4 sm:grid sm:grid-cols-[minmax(6rem,1fr)_minmax(0,36rem)_minmax(auto,1fr)] sm:gap-4"
      )
      .children(
        h.div
          .class("flex min-w-0 items-center gap-2")
          .children(
            h.span
              .class(
                "text-muted-foreground -ml-2 flex size-8 shrink-0 items-center justify-center md:hidden"
              )
              .children(Icon(h, PanelLeft, { class: "size-4" })),
            skeleton(h, "h-5 w-24")
          ),
        h.div.class("relative min-w-0 flex-1 max-sm:hidden").children(
          h.div.class(searchFieldClassName).children(
            Icon(h, Search, {
              class: "text-muted-foreground size-4 shrink-0",
            })
          )
        )
      ),
});

export function AppLoadingShell() {
  const isSettings = isSettingsPath(
    useLocation({ select: (location) => location.pathname })
  );
  return (
    <div className="flex min-h-svh w-full" data-slot="app-loading-shell">
      <EffectView component={LoadingSidebar} props={{}} />
      <main className="bg-background relative flex min-w-0 flex-1 flex-col">
        <div
          className="mx-auto w-full max-w-7xl px-4 pb-10"
          data-slot="page-loading"
        >
          {isSettings ? (
            <SettingsPageSkeleton />
          ) : (
            <EffectView component={LibraryHeader} props={{}} />
          )}
          {isSettings ? null : <CardsGridSkeleton />}
        </div>
      </main>
    </div>
  );
}
