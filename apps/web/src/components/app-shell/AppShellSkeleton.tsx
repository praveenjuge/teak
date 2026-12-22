import { AppSidebarSkeleton } from "@/components/sidebar";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { PathPageSkeleton } from "./PathPageSkeleton";

export function AppShellSkeleton({
  defaultOpen,
  defaultWidth,
}: {
  defaultOpen: boolean;
  defaultWidth: number;
}) {
  return (
    <SidebarProvider defaultOpen={defaultOpen} defaultWidth={defaultWidth}>
      <AppSidebarSkeleton />
      <SidebarInset>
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
