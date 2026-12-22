import type { ReactNode } from "react";
import { AddCardProvider } from "@/components/forms";
import { LibraryShortcuts, shortcutServices } from "@/components/shortcuts";
import { AppSidebar } from "@/components/sidebar";
import { EffectView } from "@/components/ui/EffectView";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { MAIN_CONTENT_ID } from "./mainContent";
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
  useAppScoped(() => shortcutServices, []);
  return (
    <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
      <AddCardProvider>
        <EffectView component={SkipToContent} props={{}} />
        <EffectView component={LibraryShortcuts} props={{}} />
        <AppSidebar />
        <SidebarInset id={MAIN_CONTENT_ID}>
          <div className="mx-auto w-full max-w-7xl px-4 pb-10">{children}</div>
        </SidebarInset>
      </AddCardProvider>
    </SidebarProvider>
  );
}
