import { useIntlLocale } from "@teak/i18n/react";
import { cn } from "../../lib/utils";

interface PlanOptionProps {
  badge?: string;
  disabled?: boolean;
  intervalLabel: string;
  onSelect: (planId: string) => void;
  planId: string;
  priceAmount: number;
  selected: boolean;
  title: string;
}

export function PlanOption({
  planId,
  title,
  priceAmount,
  intervalLabel,
  badge,
  disabled = false,
  selected,
  onSelect,
}: PlanOptionProps) {
  const locale = useIntlLocale();
  const formattedPrice = priceAmount
    ? `$${(priceAmount / 100).toLocaleString(locale)}`
    : "--";

  return (
    <label
      className={cn(
        "bg-card has-[:focus-visible]:ring-ring/50 relative flex cursor-pointer flex-col gap-3 rounded-xl border p-4 text-left transition-[border-color,box-shadow] has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:ring-[3px]",
        selected
          ? "border-primary ring-primary hover:border-primary ring-1"
          : "hover:border-foreground/30"
      )}
    >
      <input
        checked={selected}
        className="sr-only"
        disabled={disabled}
        name="plan"
        onChange={() => onSelect(planId)}
        type="radio"
        value={planId}
      />
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span
          aria-hidden
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-full border",
            selected && "border-primary bg-primary"
          )}
        >
          {selected ? (
            <span className="bg-primary-foreground size-1.5 rounded-full" />
          ) : null}
        </span>
      </span>
      <span className="flex items-baseline gap-1">
        <span className="text-foreground text-2xl font-semibold tracking-tight sm:text-3xl">
          {formattedPrice}
        </span>
        <span className="text-muted-foreground text-sm">{intervalLabel}</span>
      </span>
      {badge ? (
        <span className="bg-primary text-primary-foreground w-fit rounded-md px-2 py-0.5 text-[11px] leading-4 font-medium sm:rounded-full sm:text-xs">
          {badge}
        </span>
      ) : null}
    </label>
  );
}
