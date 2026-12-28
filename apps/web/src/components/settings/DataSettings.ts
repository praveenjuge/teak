import "./settings.css";
import { Cause, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { I18n } from "@/lib/i18n";
import { failedRead, LoadFailed } from "../feedback/LoadFailed";
import { ExportSection, LatestExport } from "./ExportSection";
import { ImportSection, LatestImport } from "./ImportSection";
import { settingsPage } from "./settingsView";
import "@/lib/settingsEnglish";

export const DataSettings = Html.component({
  name: "DataSettings",
  model: Schema.Struct({}),
  message: Schema.Never,
  reads: { i18n: I18n, lastExport: LatestExport, lastImport: LatestImport },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const { i18n, lastExport, lastImport } = h.reads;
    const failed = failedRead(lastExport, lastImport);
    return failed
      ? LoadFailed(h, {
          props: { boundary: "settings", error: Cause.squash(failed.cause) },
        })
      : settingsPage(
          h,
          i18n.t("settings.pages")("data.title"),
          h.div
            .attr("data-slot", "settings-group")
            .class("settings-group")
            .children(ImportSection(h, {}), ExportSection(h, {}))
        );
  },
});
