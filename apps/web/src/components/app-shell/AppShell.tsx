import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { TAGS_PATH } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { type ReactNode, useCallback } from "react";
import { preloadCardModal } from "@/components/card-modal/LazyCardModal";
import { AddCardActions, AddCardProvider } from "@/components/forms";
import { LibraryCommandsProvider } from "@/components/providers/LibraryCommandsProvider";
import { LibraryShortcuts } from "@/components/shortcuts";
import { AppSidebar, SidebarFolders } from "@/components/sidebar";
import { SidebarFoldersBoundary } from "@/components/sidebar/SidebarFoldersBoundary";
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
import { attempt, useScoped, whenIdle } from "@/lib/scoped";
import { isSettingsPath } from "@/lib/settingsSections";
import { OfflineNotice } from "./OfflineNotice";
import { MAIN_CONTENT_ID, SkipToContent } from "./SkipToContent";

// The pages the sidebar leads to. Each loads its code on first visit, which
// kept a first click on one waiting a round trip before the page changed.
const SIDEBAR_ROUTE_IDS = [
  "/_app/",
  "/_app/favorites",
  "/_app/tags",
  "/_app/f/$folderId",
  "/_app/archive",
  "/_app/trash",
  "/_app/settings",
  "/_app/settings/",
] as const;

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

  // Opening a card is the next thing most visits do.
  useScoped(() => whenIdle(Effect.tryPromise(() => preloadCardModal())), []);

  // Then the other pages' code, so following a link waits only for data,
  // which hovering it already starts to load.
  const router = useRouter();
  useScoped(
    () =>
      whenIdle(
        Effect.forEach(
          SIDEBAR_ROUTE_IDS,
          (id) =>
            Effect.suspend(() => {
              const loading = router.loadRouteChunk(router.routesById[id]);
              return loading ? attempt(() => loading) : Effect.void;
            }).pipe(Effect.ignore),
          { concurrency: "unbounded", discard: true }
        )
      ),
    [router]
  );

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

  const { signOut } = useSignOut();
  const handleSignOut = useCallback(() => {
    signOut().catch(() => undefined);
  }, [signOut]);

  return (
    <LibraryCommandsProvider>
      <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
        <AddCardProvider onNewNote={handleNewNote}>
          <SkipToContent />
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
