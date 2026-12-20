import { useLocation } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { TAGS_PATH } from "@teak/shared/webRoutes";
import { NewMenuPlaceholder } from "@/components/forms";
import { AppSidebar, SidebarFoldersSkeleton } from "@/components/sidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { folderIdForPath } from "@/lib/folders";
import {
  libraryViewForPath,
  libraryViewLabel,
  libraryViewSearchPlaceholder,
} from "@/lib/libraryViews";
import { isSettingsPath } from "@/lib/settingsSections";
import { SettingsPageSkeleton } from "../settings/SettingsPageSkeleton";
import { LibraryPageSkeleton } from "./LibraryPageSkeleton";

/**
 * The page skeleton for the current path: a library view, a folder or Tags
 * (title, search field and grid), or Settings. The loading shell shows it,
 * and a streamed library page shows it until its cards arrive.
 */
export function PathPageSkeleton() {
  const t = useTranslations("appShell.skeleton");
  const tViews = useTranslations("lib.libraryViews");
  const pathname = useLocation({ select: (location) => location.pathname });
  const view = libraryViewForPath(pathname);
  if (isSettingsPath(pathname)) {
    return <SettingsPageSkeleton />;
  }
  let title = "";
  if (view) {
    title = libraryViewLabel(view, tViews);
  } else if (pathname === TAGS_PATH) {
    title = t("tags");
  } else if (folderIdForPath(pathname)) {
    title = t("folder");
  }
  return (
    <LibraryPageSkeleton
      searchPlaceholder={
        view ? libraryViewSearchPlaceholder(view, tViews) : undefined
      }
      title={title}
    />
  );
}

export function AppShellSkeleton({
  defaultOpen,
  defaultWidth,
}: {
  defaultOpen: boolean;
  defaultWidth: number;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const view = libraryViewForPath(pathname);
  const isSettings = isSettingsPath(pathname);
  const isTags = pathname === TAGS_PATH;
  return (
    <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
      <AppSidebar
        activeView={view}
        addActions={<NewMenuPlaceholder />}
        foldersSlot={<SidebarFoldersSkeleton />}
        isSettingsActive={isSettings}
        isTagsActive={isTags}
      />
      <SidebarInset className="min-w-0">
        <div
          className="mx-auto w-full max-w-7xl px-4 pb-10"
          data-slot="page-loading"
        >
          <PathPageSkeleton />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
