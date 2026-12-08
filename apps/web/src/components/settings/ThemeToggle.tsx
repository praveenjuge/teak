import { useHydrated } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { THEME_OPTIONS, type ThemeValue } from "../../constants/settings";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";

const THEME_LABEL_KEYS = {
  system: "useSystem",
  light: "useLight",
  dark: "useDark",
} as const satisfies Record<ThemeValue, string>;

interface ThemeToggleProps {
  onThemeChange?: (theme: ThemeValue) => void;
}

/** System, Light and Dark as one segmented control. */
export function ThemeToggle({ onThemeChange }: ThemeToggleProps) {
  const t = useTranslations("settings.theme");
  const tAppearance = useTranslations("settings.appearance");
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();

  return (
    <fieldset className="bg-muted inline-flex min-w-0 rounded-lg p-0.5">
      <legend className="sr-only">{tAppearance("themeTitle")}</legend>
      {THEME_OPTIONS.map(({ value, icon: Icon }) => {
        const selected = hydrated && theme === value;
        return (
          <button
            aria-label={t(THEME_LABEL_KEYS[value])}
            aria-pressed={selected}
            className={cn(
              "focus-visible:ring-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px]",
              selected
                ? "bg-background text-foreground dark:bg-input font-medium shadow-xs"
                : // Muted text on the muted track is under 4.5:1.
                  "text-foreground/70 hover:text-foreground [&>svg]:text-foreground [&>svg]:opacity-70 hover:[&>svg]:opacity-100"
            )}
            key={value}
            onClick={() => {
              setTheme(value);
              onThemeChange?.(value);
            }}
            type="button"
          >
            <Icon className="size-3.5" />
            {t(value)}
          </button>
        );
      })}
    </fieldset>
  );
}
