import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ReactNode, useCallback, useContext } from "react";
import { AddCardProvider } from "@/components/forms";
import { LibraryShortcuts } from "@/components/shortcuts";
import { AppSidebar } from "@/components/sidebar";
import { EffectView } from "@/components/ui/EffectView";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { runAppCommand } from "@/lib/runAppCommand";
import { fire } from "@/lib/scoped";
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
  const registry = useContext(RegistryContext);
  const startNote = useCallback(
    () =>
      fire(
        Effect.provideService(
          runAppCommand({ kind: "action", id: "newNote" }),
          AtomRegistry.AtomRegistry,
          registry
        )
      ),
    [registry]
  );
  return (
    <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
      <AddCardProvider onNewNote={startNote}>
        <EffectView component={SkipToContent} props={{}} />
        <OfflineNotice />
        <LibraryShortcuts />
        <AppSidebar />
        <SidebarInset id={MAIN_CONTENT_ID}>
          <div className="mx-auto w-full max-w-7xl px-4 pb-10">{children}</div>
        </SidebarInset>
      </AddCardProvider>
    </SidebarProvider>
  );
}
