import type { ErrorComponentProps } from "@tanstack/react-router";
import { PageErrorScreen } from "@/components/feedback/PageErrorScreen";

export function SettingsError({ error }: ErrorComponentProps) {
  return (
    <PageErrorScreen
      boundary="settings"
      error={error as Error}
      withSidebarToggle={false}
    />
  );
}
