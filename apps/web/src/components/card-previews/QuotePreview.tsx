import { useTranslations } from "@teak/i18n/react";
import { Textarea } from "@/components/ui/textarea";
import type { ClientCard, GetCurrentValue } from "@/lib/cardTypes";

interface QuotePreviewProps {
  card: ClientCard;
  getCurrentValue?: GetCurrentValue;
  onContentChange: (content: string) => void;
  readOnly?: boolean;
}

export function QuotePreview({
  card,
  onContentChange,
  getCurrentValue,
  readOnly = false,
}: QuotePreviewProps) {
  const t = useTranslations("cardPreviews.quote");
  const tTypes = useTranslations("cards.types");
  const currentContent = getCurrentValue
    ? getCurrentValue("content")
    : card.content;

  return (
    <div className="flex min-h-full items-center justify-center px-6 py-12">
      <div className="relative w-fit max-w-2xl">
        <span
          aria-hidden="true"
          className="text-muted-foreground/20 pointer-events-none absolute -top-8 -left-4 font-serif text-6xl leading-none select-none"
        >
          &ldquo;
        </span>

        <Textarea
          aria-label={tTypes("quote")}
          className="min-h-0 w-auto max-w-full min-w-48 resize-none rounded-none border-0 bg-transparent p-0 text-center text-xl leading-relaxed font-medium italic shadow-none focus-visible:border-0 focus-visible:ring-0 md:text-2xl md:leading-relaxed dark:bg-transparent"
          onChange={(e) => {
            const newContent = e.target.value;
            onContentChange(newContent);
          }}
          placeholder={t("placeholder")}
          readOnly={readOnly}
          value={currentContent || ""}
        />

        <span
          aria-hidden="true"
          className="text-muted-foreground/20 pointer-events-none absolute -right-4 -bottom-12 font-serif text-6xl leading-none select-none"
        >
          &rdquo;
        </span>
      </div>
    </div>
  );
}
