import { Effect } from "effect";
import {
  type ComponentProps,
  type RefObject,
  Suspense,
  useId,
  useRef,
  useState,
} from "react";
import type { MenuShortcut } from "../../lib/cardActions";
import { ariaKeyShortcut } from "../../lib/keyboardShortcuts";
import { lazyWithPreload } from "../../lib/lazyWithPreload";
import { cn } from "../../lib/utils";
import { ShortcutTooltip } from "../shortcuts/ShortcutTooltip";
import type { CardMenuIcon } from "./CardMenuPopup";

export type CardMenuEntry =
  | { separator: string }
  | {
      destructive?: boolean;
      disabled?: boolean;
      icon: CardMenuIcon;
      iconClassName?: string;
      id: string;
      label: string;
      onSelect: () => void;
      shortcut?: MenuShortcut;
    };

interface Point {
  x: number;
  y: number;
}
export interface CardMenuOpening {
  anchor: string | Point;
  context: boolean;
  method: "keyboard" | "mouse" | "touch";
}
const Popup = lazyWithPreload(
  Effect.map(
    Effect.tryPromise(() => import("./CardMenuPopup")),
    (module) => module.CardMenuPopup
  )
);

export function useCardMenu(
  card: RefObject<HTMLDivElement | null>,
  disabled: boolean
) {
  const cardId = useId();
  const moreId = useId();
  const popupId = useId();
  const toggling = useRef(false);
  const more = useRef<HTMLButtonElement>(null);
  const [opening, setOpening] = useState<CardMenuOpening | null>(null);
  const hold = useRef<
    (Point & { timer: ReturnType<typeof setTimeout> }) | null
  >(null);
  const cancelHold = () => {
    if (hold.current) {
      clearTimeout(hold.current.timer);
    }
    hold.current = null;
  };
  const shell: ComponentProps<"div"> = disabled
    ? {}
    : {
        onContextMenu(event) {
          if (event.defaultPrevented) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          cancelHold();
          const { clientX: x, clientY: y } = event;
          setOpening({ anchor: { x, y }, context: true, method: "mouse" });
        },
        onKeyDown(event) {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            event.stopPropagation();
            setOpening({ anchor: cardId, context: true, method: "keyboard" });
          }
        },
        // Keep the grid scrollable. A second finger or moving outside the
        // same 10px tolerance as Effect UI's contextTrigger cancels the hold.
        onTouchStart(event) {
          cancelHold();
          if (event.touches.length !== 1) {
            return;
          }
          const { clientX: x, clientY: y } = event.touches[0];
          hold.current = {
            x,
            y,
            timer: setTimeout(() => {
              hold.current = null;
              if (card.current?.isConnected) {
                setOpening({
                  anchor: { x, y },
                  context: true,
                  method: "touch",
                });
              }
            }, 500),
          };
        },
        onTouchMove(event) {
          const touch = event.touches[0];
          const start = hold.current;
          if (
            start &&
            (event.touches.length !== 1 ||
              Math.abs(touch.clientX - start.x) > 10 ||
              Math.abs(touch.clientY - start.y) > 10)
          ) {
            cancelHold();
          }
        },
        onTouchCancel: cancelHold,
        onTouchEnd: cancelHold,
        onClickCapture(event) {
          if (opening?.context) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
      };
  const expanded = Boolean(opening && !opening.context);
  const trigger = {
    ref: more,
    id: moreId,
    "aria-haspopup": "menu" as const,
    "aria-expanded": expanded,
    "aria-controls": expanded ? popupId : undefined,
    "data-popup-open": expanded ? "" : undefined,
    // An external anchor counts as outside. Remember the toggle before
    // Menu dismisses on pointerdown or focus, ahead of the button click.
    onPointerDown: () => {
      toggling.current = expanded;
    },
    onPointerCancel: () => {
      toggling.current = false;
    },
    onClick: (event: React.MouseEvent) => {
      const close = expanded || toggling.current;
      toggling.current = false;
      setOpening(
        close
          ? null
          : {
              anchor: moreId,
              context: false,
              method: event.detail === 0 ? "keyboard" : "mouse",
            }
      );
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setOpening({ anchor: moreId, context: false, method: "keyboard" });
      }
    },
  };
  return {
    cardId,
    shell,
    trigger,
    open: Boolean(opening) && !disabled,
    popup(entries: CardMenuEntry[], label: string) {
      if (!opening || disabled) {
        return null;
      }
      return (
        <Suspense fallback={null}>
          <Popup
            entries={entries}
            id={popupId}
            label={label}
            onClose={(restore) => {
              setOpening(null);
              if (restore) {
                (opening.context ? card : more).current?.focus({
                  preventScroll: true,
                });
              }
            }}
            opening={opening}
          />
        </Suspense>
      );
    },
  };
}

export function QuickActionButton({
  children,
  className,
  label,
  pressed,
  ref,
  shortcut,
  ...props
}: ComponentProps<"button"> & {
  label: string;
  pressed?: boolean;
  shortcut?: readonly string[];
}) {
  const button = (
    <button
      aria-keyshortcuts={shortcut ? ariaKeyShortcut(shortcut) : undefined}
      aria-label={label}
      aria-pressed={pressed}
      className={cn(
        "bg-background/85 text-foreground hover:bg-background data-popup-open:bg-background flex size-7 items-center justify-center rounded-full shadow-sm ring-1 ring-black/5 backdrop-blur-md transition-colors dark:ring-white/10 [&_svg]:size-3.5 [&_svg]:opacity-80 [&_svg]:transition-opacity hover:[&_svg]:opacity-100",
        className
      )}
      ref={ref}
      tabIndex={-1}
      title={shortcut ? undefined : label}
      type="button"
      {...props}
    >
      {children}
    </button>
  );
  return shortcut ? (
    <ShortcutTooltip keys={shortcut} label={label}>
      {button}
    </ShortcutTooltip>
  ) : (
    button
  );
}
