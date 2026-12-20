import { useTranslations } from "@teak/i18n/react";
import { Effect } from "effect";
import { Fragment } from "react";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { onDemand } from "@/lib/lazyWithPreload";
import { useIsApplePlatform } from "../../hooks/useIsApplePlatform";
import { platformKey, type ShortcutRow } from "../../lib/keyboardShortcuts";
import { cn } from "../../lib/utils";
import { shortcutAccessibleLabel } from "./shortcutAccessibleLabel";

export const KeyboardShortcutsDialog = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ShortcutsSheet")),
    (module) => module.ShortcutsSheet
  )
);

function ShortcutRowKeys({ row }: { row: ShortcutRow }) {
  const t = useTranslations("modals.shortcuts");
  const apple = useIsApplePlatform();
  const shown = {
    ...row,
    keys: row.keys.map((key) => platformKey(key, apple)),
  };
  return (
    <KbdGroup>
      <span className="sr-only">{shortcutAccessibleLabel(shown, t)}</span>
      {shown.keys.map((key, index) => (
        <Fragment key={key}>
          {row.sequence && index > 0 && (
            <span aria-hidden="true" className="text-muted-foreground text-xs">
              {t("then")}
            </span>
          )}
          <Kbd
            aria-hidden="true"
            className={cn(row.syntax && "font-mono tracking-normal")}
          >
            {key}
          </Kbd>
        </Fragment>
      ))}
    </KbdGroup>
  );
}

export function ShortcutHint({ row }: { row: ShortcutRow }) {
  return <ShortcutRowKeys row={row} />;
}
