import type { HTMLAttributes, ReactElement } from "react";

/**
 * Renders a menu popup that leaves the accessibility tree and stops taking
 * input as soon as it closes, while its exit animation still plays, so a
 * closing menu's items are never announced or clicked beside the next one's.
 */
export const hideClosingMenu = (
  props: HTMLAttributes<HTMLDivElement>,
  state: { open: boolean }
): ReactElement => (
  <div
    {...props}
    aria-hidden={state.open ? undefined : true}
    inert={!state.open}
  />
);
