import { useRouter } from "@tanstack/react-router";
import { APP_BASE_PATH, SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import type * as Html from "effect/ui/html/Html";
import {
  ArrowDownUp,
  Palette,
  Plug,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "vadivam";
import { Icon } from "../ui/Icon";

const sections = {
  plan: [Sparkles, "bg-amber-500"],
  appearance: [Palette, "bg-indigo-500"],
  integrations: [Plug, "bg-emerald-500"],
  security: [ShieldCheck, "bg-blue-500"],
  data: [ArrowDownUp, "bg-cyan-600"],
} as const;

export const ids = Object.keys(sections) as (keyof typeof sections)[];
export const Section = Schema.Literals(ids);

const tiles = { account: [UserRound, "bg-zinc-500"], ...sections } as const;
export const SectionId = Schema.Union([Schema.Literal("account"), Section]);
export const Navigation = Schema.Union([
  Schema.TaggedStruct("Navigate", { id: SectionId, upgrade: Schema.Boolean }),
  Schema.TaggedStruct("Preload", { id: SectionId }),
]);

export function anchor<M>(
  h: Html.H<M | typeof Navigation.Type>,
  id: typeof SectionId.Type,
  upgrade = false
) {
  const preload = { _tag: "Preload", id } as const;
  return h.a
    .attr("href", APP_BASE_PATH + SETTINGS_PATHS[id])
    .on("focus", preload)
    .on("pointerenter", preload)
    .on(
      "click",
      ({ button, ctrl, shift, alt, meta }) =>
        button !== 0 || ctrl || shift || alt || meta
          ? undefined
          : { _tag: "Navigate", id, upgrade },
      { preventDefault: true }
    );
}

export function sectionTile<M>(
  h: Html.H<M>,
  id: typeof SectionId.Type,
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

export function useSettingsNavigation() {
  const router = useRouter();
  return (message: typeof Navigation.Type) => {
    const to = SETTINGS_PATHS[message.id];
    if (message._tag === "Preload") {
      router.preloadRoute({ to });
    } else {
      router.navigate({ to });
    }
  };
}
