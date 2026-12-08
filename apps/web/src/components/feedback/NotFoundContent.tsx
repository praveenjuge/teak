import { Link } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { buttonVariants } from "@/components/ui/button";
import { Wordmark } from "@/components/Wordmark";

export function NotFoundContent() {
  const t = useTranslations("app.notFound");
  return (
    <div className="flex max-w-xs flex-col items-center gap-6 text-center">
      <Wordmark className="text-foreground h-6 w-auto" variant="current" />
      <div className="space-y-2">
        <h1 className="text-foreground text-lg font-semibold">{t("title")}</h1>
        <p className="text-muted-foreground text-base text-balance">
          {t("body")}
        </p>
      </div>
      <Link
        className={buttonVariants({ className: "min-w-32", size: "lg" })}
        to="/"
      >
        {t("goHome")}
      </Link>
    </div>
  );
}
