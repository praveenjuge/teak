import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { PanelLeft } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import { Sidebar, sidebarCommands, ToggleSidebar } from "@/lib/sidebar";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

/** The same button, for Effect UI views. */
export const SidebarToggleButton = Html.component({
  name: "SidebarToggle",
  props: Schema.Struct({ class: Schema.optional(Schema.String) }),
  model: Schema.Null,
  message: Message,
  reads: { i18n: I18n, sidebar: Sidebar },
})
  .make({
    init: () => null,
    update: ($) => $.run(ToggleSidebar.make({})),
    view: (h) => {
      const { i18n, sidebar } = h.reads;
      const isOpen = sidebar?.isMobile ? sidebar.openMobile : sidebar?.open;
      return h.button
        .attrs({
          "aria-expanded": isOpen ? "true" : "false",
          "aria-label": i18n.t("sidebar")("toggle"),
          "data-sidebar": "trigger",
          "data-slot": "button",
          type: "button",
        })
        .class(
          buttonVariants({
            className: "text-muted-foreground size-8 shrink-0 md:hidden",
            size: "icon",
            variant: "ghost",
          }),
          !sidebar && "hidden",
          h.props.class
        )
        .on("click", Message.Clicked())
        .children(Icon(h, PanelLeft, { class: "size-4" }));
    },
  })
  .pipe(Component.provide(sidebarCommands));

/** Opens the sidebar's drawer on a phone. */
export function SidebarToggle({ className }: { className?: string }) {
  return (
    <EffectView component={SidebarToggleButton} props={{ class: className }} />
  );
}
