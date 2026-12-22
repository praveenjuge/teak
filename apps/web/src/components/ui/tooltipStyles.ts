// Shared by every Effect UI Tooltip: its positioner, popup and arrow.
export const tooltipPositioner =
  "m-0 overflow-visible border-0 bg-transparent p-0";
export const tooltipPopup =
  "bg-foreground text-background flex w-fit origin-(--transform-origin) items-center gap-2 rounded-md px-3 py-1.5 text-xs text-balance transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none";
export const tooltipArrow =
  "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1";
