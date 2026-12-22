import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import { MOBILE_BREAKPOINT } from "@/hooks/useIsMobile";

/** Whether the window is as narrow as a phone's. */
export const phoneAtom = Atom.readable((get) => {
  if (typeof window === "undefined") {
    return false;
  }
  const isPhone = () => window.innerWidth < MOBILE_BREAKPOINT;
  const media = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
  const follow = () => get.setSelf(isPhone());
  media.addEventListener("change", follow);
  get.addFinalizer(() => media.removeEventListener("change", follow));
  return isPhone();
});

/** What a component lists in `reads` to lay itself out for a phone. */
export const OnPhone = UiAtom.share(phoneAtom, { name: "OnPhone" });
