import "./settings.css";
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
  plan: [Sparkles, "settings-tile-plan"],
  appearance: [Palette, "settings-tile-appearance"],
  integrations: [Plug, "dot-green"],
  security: [ShieldCheck, "dot-blue"],
  data: [ArrowDownUp, "settings-tile-data"],
} as const;

export const ids = Object.keys(sections) as (keyof typeof sections)[];
export type Section = keyof typeof sections;

const tiles = {
  account: [UserRound, "settings-tile-account"],
  ...sections,
} as const;

export function sectionTile<M>(
  h: Html.H<M>,
  id: SettingsSectionId,
  small = false
) {
  const [icon, color] = tiles[id];
  return h.span
    .attr("aria-hidden", "true")
    .class("section-tile", small ? "section-tile-sm" : "section-tile-lg", color)
    .children(Icon(h, icon, { class: small ? "icon-sm" : "icon-md" }));
}
