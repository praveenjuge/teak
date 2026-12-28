import { Cause, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { dataOf } from "@/lib/appStore/store";
import { I18n } from "@/lib/i18n";
import { failedRead, LoadFailed } from "../feedback/LoadFailed";
import { Account } from "./account";
import { DeleteAccount } from "./DeleteAccount";
import { ConnectedApps, Devices } from "./SecurityConnections";
import { listSkeleton, settingsList, settingsPage } from "./settingsView";
import "@/lib/settingsEnglish";

export const SecuritySettings = Html.component({
  name: "SecuritySettings",
  model: Schema.Struct({}),
  message: Schema.Never,
  reads: { account: Account, i18n: I18n },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const { account, i18n } = h.reads;
    const failed = failedRead(account);
    if (failed) {
      return LoadFailed(h, {
        props: { boundary: "settings", error: Cause.squash(failed.cause) },
      });
    }
    const t = i18n.t("settings.connections");
    const owner = dataOf(account)?.id;
    return settingsPage(
      h,
      i18n.t("settings.pages")("security.title"),
      owner
        ? Devices(h, { key: owner, props: { owner } })
        : settingsList(
            h,
            { id: "devices", title: t("devicesTitle") },
            listSkeleton(h, t("loadingDevices"), 1)
          ),
      owner
        ? ConnectedApps(h, { key: owner, props: { owner } })
        : settingsList(
            h,
            { id: "connected-apps", title: t("appsTitle") },
            listSkeleton(h, t("loadingApps"), 1)
          ),
      DeleteAccount(h, {})
    );
  },
});
