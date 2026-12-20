import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";
import {
  SecurityConnections,
  type SecurityConnectionsProps,
} from "./SecurityConnections";
import { SettingsPageIntro, SettingsStack } from "./SettingsSection";

const RequestDeletion = Schema.TaggedStruct("RequestDeletion", {});
const DangerZone = Html.component({
  name: "DangerZone",
  props: Schema.Struct({ title: Schema.String, action: Schema.String }),
  model: Schema.Struct({}),
  message: RequestDeletion,
  events: RequestDeletion,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const heading = h.div
      .class("min-w-0 flex-1 basis-24")
      .children(
        h.h3
          .attr("id", "danger-zone-title")
          .class("text-destructive text-sm leading-5 font-normal")
          .children(h.props.title)
      );
    const action = h.button
      .attrs({ type: "button", "data-slot": "button" })
      .class(
        buttonVariants({ size: "sm", variant: "outline" }),
        "border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
      )
      .on("click", { _tag: "RequestDeletion" })
      .children(h.props.action);
    const row = h.div
      .attr("data-slot", "settings-row")
      .class(
        "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
      )
      .children(heading, action);
    return h.section
      .attrs({
        id: "danger-zone",
        "aria-labelledby": "danger-zone-title",
        "data-slot": "settings-section",
      })
      .class("scroll-mt-20")
      .children(
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(row)
      );
  },
});

export function SecuritySettings({
  onDeleteClick,
  ...connections
}: SecurityConnectionsProps & { onDeleteClick: () => void }) {
  const t = useTranslations("settings.dangerZone");
  const tPages = useTranslations("settings.pages");
  return (
    <>
      <SettingsPageIntro title={tPages("security.title")} />
      <SettingsStack>
        <SecurityConnections {...connections} />
        <EffectView
          component={DangerZone}
          onEmit={onDeleteClick}
          props={{ title: t("title"), action: t("action") }}
        />
      </SettingsStack>
    </>
  );
}
