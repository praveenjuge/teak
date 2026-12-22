import { useTranslations } from "@teak/i18n/react";
import { LoaderCircle } from "vadivam";
import { IconSvg } from "@/components/ui/IconSvg";

import { cn } from "../../lib/utils";

interface SpinnerProps {
  className?: string;
}

function Spinner({ className }: SpinnerProps) {
  const t = useTranslations("ui");
  return (
    <IconSvg
      aria-label={t("loading")}
      className={cn("fallback:size-4 animate-spin", className)}
      icon={LoaderCircle}
      role="status"
    />
  );
}

export { Spinner };
