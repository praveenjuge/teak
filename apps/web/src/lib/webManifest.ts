import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { APP_BACKGROUND_COLOR } from "./appTheme";
import {
  SHARE_ACTION_PATH,
  SHARE_FILES_FIELD,
  SHARE_TEXT_FIELDS,
  type ShareTextField,
} from "./share/sharedContent";

const shareTextParams = Object.fromEntries(
  SHARE_TEXT_FIELDS.map((field) => [field, field])
) as Record<ShareTextField, ShareTextField>;

export function webManifest() {
  return {
    name: "Teak",
    short_name: "Teak",
    description:
      "Save links, notes and files in a private library and search them across devices.",
    // The app lives at /app; the id stays "/app/" so an install made there
    // is the same app after updates.
    id: `${APP_BASE_PATH}/`,
    start_url: `${APP_BASE_PATH}/`,
    scope: `${APP_BASE_PATH}/`,
    display: "standalone",
    background_color: APP_BACKGROUND_COLOR.light,
    theme_color: APP_BACKGROUND_COLOR.light,
    icons: [
      {
        src: "/app/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/app/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/app/icons/maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/app/icons/maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    share_target: {
      action: SHARE_ACTION_PATH,
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        ...shareTextParams,
        files: [
          {
            name: SHARE_FILES_FIELD,
            accept: [
              "image/*",
              "video/*",
              "audio/*",
              "application/pdf",
              "text/*",
              "*/*",
            ],
          },
        ],
      },
    },
  };
}
