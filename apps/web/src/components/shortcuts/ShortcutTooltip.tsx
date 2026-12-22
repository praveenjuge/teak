import { Effect } from "effect";
import {
  cloneElement,
  type HTMLAttributes,
  type ReactElement,
  Suspense,
  useId,
  useState,
} from "react";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { lazyWithPreload } from "@/lib/lazyWithPreload";
import { after, fire, useScoped } from "@/lib/scoped";
import { useIsApplePlatform } from "../../hooks/useIsApplePlatform";
import { platformKey } from "../../lib/keyboardShortcuts";

export function ShortcutKeys({
  className,
  keys,
}: {
  className?: string;
  keys: readonly string[];
}) {
  const apple = useIsApplePlatform();
  return (
    <KbdGroup aria-hidden="true" className={className}>
      {keys.map((key) => (
        <Kbd key={key}>{platformKey(key, apple)}</Kbd>
      ))}
    </KbdGroup>
  );
}

export const PRIMARY_BUTTON_KEYS_CLASS =
  "max-sm:hidden [&_kbd]:border-transparent [&_kbd]:bg-primary-foreground/20 [&_kbd]:text-primary-foreground";

const Tip = lazyWithPreload(
  Effect.map(
    Effect.tryPromise(() => import("./ShortcutTip")),
    (module) => module.ShortcutTip
  )
);

const HOVER_DELAY_MS = 300;

type TipState = "unused" | "waiting" | "open" | "closed";
const resting = (state: TipState): TipState =>
  state === "waiting" ? "unused" : state;

// A tooltip may wrap a group of buttons, so its focus can be inside it.
const holdsKeyboardFocus = (element: Element) =>
  element.matches(":focus-visible") ||
  element.querySelector(":focus-visible") !== null;

export interface ShortcutTooltipProps {
  children: ReactElement<HTMLAttributes<HTMLElement>>;
  delay?: number;
  disabled?: boolean;
  keys?: readonly string[];
  label: string;
  /** Shown quietly after the label, like a folder's count. */
  note?: string;
  /** The keys are pressed one after the other, not together. */
  sequence?: boolean;
  side?: "top" | "right" | "bottom" | "left";
}

/**
 * Names the button it wraps, with its shortcut, on hover or keyboard focus.
 * Effect UI draws the popup, which loads with the first button pointed at.
 */
export function ShortcutTooltip({
  children,
  delay = HOVER_DELAY_MS,
  disabled = false,
  keys = [],
  label,
  note,
  sequence,
  side = "bottom",
}: ShortcutTooltipProps) {
  const apple = useIsApplePlatform();
  const ownId = useId();
  const [state, setState] = useState<TipState>("unused");
  const open = state === "open" && !disabled;
  const close = () =>
    setState((current) => (current === "open" ? "closed" : resting(current)));
  useScoped(
    () =>
      state === "waiting" ? after(delay, () => setState("open")) : Effect.void,
    [delay, state]
  );

  const button = children.props;
  const id = button.id ?? ownId;
  const Popup = Tip.loaded() ?? Tip;
  return (
    <>
      {cloneElement(children, {
        id,
        // The button's own menu may be what is open.
        ...(open ? { "data-popup-open": "" } : {}),
        onBlur(event) {
          button.onBlur?.(event);
          close();
        },
        onClick(event) {
          close();
          button.onClick?.(event);
        },
        onFocus(event) {
          button.onFocus?.(event);
          if (!disabled && holdsKeyboardFocus(event.currentTarget)) {
            setState("open");
          }
        },
        onPointerDown(event) {
          button.onPointerDown?.(event);
          close();
        },
        onPointerEnter(event) {
          button.onPointerEnter?.(event);
          if (!(disabled || open) && event.pointerType !== "touch") {
            fire(Effect.ignore(Effect.tryPromise(Tip.preload)));
            setState("waiting");
          }
        },
        onPointerLeave(event) {
          button.onPointerLeave?.(event);
          if (!holdsKeyboardFocus(event.currentTarget)) {
            close();
          }
        },
      })}
      {state === "open" || state === "closed" ? (
        <Suspense fallback={null}>
          <Popup
            anchor={id}
            keys={keys.map((key) => platformKey(key, apple))}
            label={label}
            note={note}
            onClose={close}
            open={open}
            sequence={sequence}
            side={side}
          />
        </Suspense>
      ) : null}
    </>
  );
}
