import type * as Html from "effect/ui/html/Html";
import {
  ArrowDownUp,
  Palette,
  Plug,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "vadivam";
import type { SettingsSectionId } from "@/lib/settingsSections";
import { Icon } from "../ui/Icon";

const sections = {
  plan: [Sparkles, "bg-amber-500"],
  appearance: [Palette, "bg-indigo-500"],
  integrations: [Plug, "bg-emerald-500"],
  security: [ShieldCheck, "bg-blue-500"],
  data: [ArrowDownUp, "bg-cyan-600"],
} as const;

export const ids = Object.keys(sections) as (keyof typeof sections)[];
export type Section = keyof typeof sections;

const tiles = { account: [UserRound, "bg-zinc-500"], ...sections } as const;

export function sectionTile<M>(
  h: Html.H<M>,
  id: SettingsSectionId,
  small = false
) {
  const [icon, color] = tiles[id];
  return h.span
    .attr("aria-hidden", "true")
    .class(
      "flex shrink-0 items-center justify-center text-white",
      small ? "size-[22px] rounded-md" : "size-7 rounded-lg",
      color
    )
    .children(Icon(h, icon, { class: small ? "size-3.5" : "size-4" }));
}
