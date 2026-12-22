import { useTranslations } from "@teak/i18n/react";
import { PanelLeft } from "vadivam";
import { Button } from "@/components/ui/button";
import { IconSvg } from "@/components/ui/IconSvg";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { cn } from "../../lib/utils";

export function SidebarToggle({ className }: { className?: string }) {
  const t = useTranslations("sidebar");
  const sidebar = useOptionalSidebar();
  if (!sidebar) {
    return null;
  }
  const isOpen = sidebar.isMobile ? sidebar.openMobile : sidebar.open;
  return (
    <Button
      aria-expanded={isOpen}
      aria-label={t("toggle")}
      className={cn(
        "text-muted-foreground size-8 shrink-0 md:hidden",
        className
      )}
      data-sidebar="trigger"
      onClick={sidebar.toggleSidebar}
      size="icon"
      type="button"
      variant="ghost"
    >
      <IconSvg className="size-4" icon={PanelLeft} />
    </Button>
  );
}
