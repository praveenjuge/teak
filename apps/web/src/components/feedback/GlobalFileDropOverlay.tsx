import { useTranslations } from "@teak/i18n/react";
import { Upload } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";

interface GlobalFileDropOverlayProps {
  isDragActive: boolean;
}

export function GlobalFileDropOverlay({
  isDragActive,
}: GlobalFileDropOverlayProps) {
  const t = useTranslations("feedback.fileDrop");
  if (!isDragActive) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50"
      data-testid="global-file-drop-overlay"
    >
      <div className="border-primary/60 absolute inset-2 rounded-xl border-2 border-dashed" />
      <div className="bg-primary text-primary-foreground absolute top-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full px-4 py-1.5 text-xs shadow-sm">
        <IconSvg className="size-3.5" icon={Upload} />
        <span className="font-medium">{t("dropFiles")}</span>
      </div>
    </div>
  );
}
