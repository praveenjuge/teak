import type * as Html from "effect/ui/html/Html";
import { LoaderCircle } from "vadivam";
import { Icon } from "./Icon";
import { kbdClass, skeletonClass } from "./partStyles";

/** One key's cap. Decorative: the control it's on names its own shortcut. */
export const kbd = <M>(h: Html.H<M>, key: string, className?: string) =>
  h.kbd
    .attrs({ "aria-hidden": "true", "data-slot": "kbd" })
    .class(kbdClass, className)
    .children(key);

/** A shortcut's keys, with `between` ("then") between keys pressed one after the other. */
export const kbdGroup = <M>(
  h: Html.H<M>,
  keys: readonly string[],
  options: {
    readonly class?: string;
    readonly key?: string;
    readonly between?: string;
  } = {}
) =>
  h.span
    .attrs({ "aria-hidden": "true", "data-slot": "kbd-group" })
    .class("inline-flex items-center gap-1", options.class)
    .children(
      keys.flatMap((key, index) => [
        options.between && index > 0
          ? h.span
              .class("text-muted-foreground text-xs")
              .children(options.between)
          : null,
        kbd(h, key, options.key),
      ])
    );

export const spinner = <M>(h: Html.H<M>, label: string, className?: string) =>
  h.span.attrs({ role: "status", "aria-label": label }).children(
    Icon(h, LoaderCircle, {
      class: className ? `animate-spin ${className}` : "size-4 animate-spin",
    })
  );

export const skeleton = <M>(h: Html.H<M>, className?: string) =>
  h.div.attr("data-slot", "skeleton").class(skeletonClass, className);
