import * as Component from "effect/ui/Component";
import { loadPart } from "@/lib/loadPart";

/** Each page of Settings, which loads with the first visit to it. */
export const SETTINGS_PAGES = {
  account: Component.lazy("AccountSettings", () =>
    loadPart(
      () => import("@/components/settings/AccountSettings"),
      (m) => m.AccountSettings
    )
  ),
  appearance: Component.lazy("AppearanceSettings", () =>
    loadPart(
      () => import("@/components/settings/AppearanceSettings"),
      (m) => m.AppearanceSettings
    )
  ),
  data: Component.lazy("DataSettings", () =>
    loadPart(
      () => import("@/components/settings/DataSettings"),
      (m) => m.DataSettings
    )
  ),
  integrations: Component.lazy("IntegrationsSettings", () =>
    loadPart(
      () => import("@/components/settings/IntegrationsSettings"),
      (m) => m.IntegrationsSettings
    )
  ),
  plan: Component.lazy("PlanSettings", () =>
    loadPart(
      () => import("@/components/settings/PlanSettings"),
      (m) => m.PlanSettings
    )
  ),
  security: Component.lazy("SecuritySettings", () =>
    loadPart(
      () => import("@/components/settings/SecuritySettings"),
      (m) => m.SecuritySettings
    )
  ),
};
