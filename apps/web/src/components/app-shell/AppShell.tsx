import type { ReactNode } from "react";
import { addCardServices } from "@/components/forms/addCardServices";
import { shortcutServices } from "@/components/shortcuts";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import { EffectView } from "@/components/ui/EffectView";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { useAppScoped } from "@/lib/appStore/useAppEffects";
import { MAIN_CONTENT_ID } from "./mainContent";
import { ShellOverlays } from "./ShellOverlays";

export function AppShell({
  children,
  defaultOpen,
  defaultWidth,
}: {
  children: ReactNode;
  defaultOpen: boolean;
  defaultWidth: number;
}) {
  useAppScoped(() => addCardServices, []);
  useAppScoped(() => shortcutServices, []);
  return (
    <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
      <EffectView component={ShellOverlays} props={{}} />
      <EffectView component={AppSidebar} props={{}} />
      <SidebarInset id={MAIN_CONTENT_ID}>
        <div className="mx-auto w-full max-w-7xl px-4 pb-10">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
