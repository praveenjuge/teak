import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Menu } from "effect/ui/kit";
import { ArrowUpRight, LogOut, Upload } from "vadivam";
import { APP_URL } from "../../lib/appUrl";
import { I18n, Icon, MenuTrigger, MenuTriggerIcon, translate } from "./view";

// The header's account menu. The kit's Menu (and the positioning it brings)
// is about a third of the popup's code and only matters once the menu is
// opened, so SignedIn loads this module lazily, after the first paint.

const MENU_POPUP_ID = "teak-account-menu";

const menuItemClass =
  "flex h-8 w-full cursor-default items-center gap-2 rounded-lg px-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent data-highlighted:bg-accent disabled:opacity-50 aria-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";

export const AccountMenuEvents = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
  Toggled: { open: Schema.Boolean },
});

const AccountMenuMessage = UiSchema.TaggedEnum({
  Picked: { value: Schema.String },
  Toggled: { open: Schema.Boolean },
});

export const AccountMenu = Html.component({
  events: AccountMenuEvents,
  message: AccountMenuMessage,
  model: Schema.Struct({}),
  name: "AccountMenu",
  props: Schema.Struct({
    email: Schema.String,
    i18n: I18n,
    open: Schema.Boolean,
    signingOut: Schema.Boolean,
    uploading: Schema.Boolean,
  }),
}).make({
  init: () => ({}),
  update: ($, message) =>
    AccountMenuMessage.match(message, {
      Picked: ({ value }) => $.emit(AccountMenuEvents.Picked({ value })),
      Toggled: ({ open }) => $.emit(AccountMenuEvents.Toggled({ open })),
    }),
  view: (h) => {
    const props = h.props;
    const t = translate(props.i18n, "extension.popup");
    return Menu(h, {
      onEmit: {
        Highlighted: () => undefined,
        Picked: ({ value }) => AccountMenuMessage.Picked({ value }),
        RequestedClose: () => AccountMenuMessage.Toggled({ open: false }),
        RequestedOpen: () => AccountMenuMessage.Toggled({ open: true }),
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      props: {
        align: "end",
        id: MENU_POPUP_ID,
        items: [
          { label: t("openTeak"), value: "open" },
          {
            disabled: props.uploading,
            label: t("uploadFile"),
            value: "upload",
          },
          {
            disabled: props.signingOut,
            label: t("signOut"),
            value: "sign-out",
          },
        ],
        modal: false,
        open: props.open,
        side: "bottom",
        sideOffset: 6,
      },
      view: (menu) =>
        h.div.class("relative").children(
          menu
            .trigger({ element: MenuTrigger(h, props.i18n) })
            .children(MenuTriggerIcon(h)),
          menu.positioner(h.div.class("z-20")).children(
            menu
              .popup(
                h.div
                  .attr("aria-label", t("menu"))
                  .class(
                    "bg-popover text-popover-foreground w-60 origin-top-right rounded-xl border p-1 shadow-lg shadow-black/5 outline-none transition-[opacity,scale] duration-150 starting:scale-95 starting:opacity-0"
                  )
              )
              .children(
                h.p
                  .attr("title", props.email)
                  .class(
                    "text-muted-foreground truncate px-2 pt-1.5 pb-2 text-xs"
                  )
                  .children(props.email),
                menu
                  .linkItem({
                    element: h.a
                      .attrs({
                        href: APP_URL,
                        rel: "noopener noreferrer",
                        target: "_blank",
                      })
                      .class(menuItemClass),
                    value: "open",
                  })
                  .children(Icon(h, ArrowUpRight), t("openTeak")),
                menu
                  .item({
                    element: h.div.class(menuItemClass),
                    value: "upload",
                  })
                  .children(Icon(h, Upload), t("uploadFile")),
                menu.separator(h.div.class("bg-border -mx-1 my-1 h-px")),
                menu
                  .item({
                    element: h.div.class(menuItemClass),
                    value: "sign-out",
                  })
                  .children(Icon(h, LogOut), t("signOut"))
              )
          )
        ),
    });
  },
});
