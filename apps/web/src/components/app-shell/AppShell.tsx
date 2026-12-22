import { useLocation, useNavigate } from "@tanstack/react-router";
import { TAGS_PATH } from "@teak/shared/webRoutes";
import { type ReactNode, useCallback } from "react";
import { AddCardActions, AddCardProvider } from "@/components/forms";
import { LibraryCommandsProvider } from "@/components/providers/LibraryCommandsProvider";
import { LibraryShortcuts } from "@/components/shortcuts";
import { AppSidebar, SidebarFolders } from "@/components/sidebar";
import { SidebarFoldersBoundary } from "@/components/sidebar/SidebarFoldersBoundary";
import { EffectView } from "@/components/ui/EffectView";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useSignOut } from "@/hooks/useSignOut";
import { folderIdForPath } from "@/lib/folders";
import { startNewNote } from "@/lib/keyboardShortcuts";
import {
  type GoToViewOptions,
  type LibraryView,
  libraryViewForPath,
  libraryViewHref,
} from "@/lib/libraryViews";
import { isSettingsPath } from "@/lib/settingsSections";
import { MAIN_CONTENT_ID } from "./mainContent";
import { OfflineNotice } from "./OfflineNotice";
import { SkipToContent } from "./SkipToContent";

export function AppShell({
  children,
  defaultOpen,
  defaultWidth,
}: {
  children: ReactNode;
  defaultOpen: boolean;
  defaultWidth: number;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigate = useNavigate();
  const view = libraryViewForPath(pathname);
  const folderId = folderIdForPath(pathname);

  const handleGoToView = useCallback(
    (target: LibraryView, options?: GoToViewOptions) => {
      navigate({ href: libraryViewHref(target, options) });
    },
    [navigate]
  );

  const handleNewNote = useCallback(
    () => startNewNote(handleGoToView),
    [handleGoToView]
  );

  const handleNavigate = useCallback(
    (href: string) => {
      const samePage = href.startsWith(`${pathname}?`);
      navigate({ href, resetScroll: !samePage });
    },
    [pathname, navigate]
  );

  const { signOut: handleSignOut } = useSignOut();

  return (
    <LibraryCommandsProvider>
      <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
        <AddCardProvider onNewNote={handleNewNote}>
          <EffectView component={SkipToContent} props={{}} />
          <OfflineNotice />
          <LibraryShortcuts
            onGoToView={handleGoToView}
            onNavigate={handleNavigate}
            onSignOut={handleSignOut}
            pathname={pathname}
          />
          <AppSidebar
            activeView={view}
            addActions={<AddCardActions />}
            foldersSlot={
              <SidebarFoldersBoundary>
                <SidebarFolders
                  activeFolderId={folderId}
                  onActiveFolderDeleted={() => {
                    navigate({ href: "/" });
                  }}
                />
              </SidebarFoldersBoundary>
            }
            isSettingsActive={isSettingsPath(pathname)}
            isTagsActive={pathname === TAGS_PATH}
          />
          <SidebarInset className="min-w-0 outline-none" id={MAIN_CONTENT_ID}>
            <div className="mx-auto w-full max-w-7xl px-4 pb-10">
              {children}
            </div>
          </SidebarInset>
        </AddCardProvider>
      </SidebarProvider>
    </LibraryCommandsProvider>
  );
}
