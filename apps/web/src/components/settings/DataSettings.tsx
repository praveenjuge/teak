import { useTranslations } from "@teak/i18n/react";
import type { Effect } from "effect";
import { ExportPanel, type ExportState } from "./ExportPanel";
import { ImportPanel } from "./ImportPanel";
import { SettingsPageIntro, SettingsStack } from "./SettingsSection";

interface DataSettingsProps {
  exportLoading: boolean;
  exportState: ExportState | null | undefined;
  onCancelExport: (exportId: string) => Effect.Effect<void, unknown>;
  onDownloadExport: (exportId: string) => Effect.Effect<void, unknown>;
  onStartExport: () => Effect.Effect<void, unknown>;
}

export function DataSettings({
  exportLoading,
  exportState,
  onCancelExport,
  onDownloadExport,
  onStartExport,
}: DataSettingsProps) {
  const tPages = useTranslations("settings.pages");
  return (
    <>
      <SettingsPageIntro title={tPages("data.title")} />
      <SettingsStack>
        <ImportPanel />
        <ExportPanel
          exportState={exportState}
          isLoading={exportLoading}
          onCancelExport={onCancelExport}
          onDownloadExport={onDownloadExport}
          onStartExport={onStartExport}
        />
      </SettingsStack>
    </>
  );
}
