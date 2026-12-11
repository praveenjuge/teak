// Builds the browser extension's manifest strings
// (apps/extension/public/_locales/<locale>/messages.json) from the
// `extension.manifest` messages in packages/i18n, as apps/apple/scripts/i18n.ts
// does for the Safari extension. scripts/repo/generated-copies.ts writes them.
import { join } from "node:path";
import { Data, Effect } from "effect";
import { flattenCatalog } from "../../packages/i18n/src/catalog";
import {
  extensionLocaleDir,
  SUPPORTED_LOCALES,
} from "../../packages/i18n/src/locales";
import { readJsonc } from "./files.ts";

const ROOT = join(import.meta.dir, "../..");
const PREFIX = "extension.manifest.";

/**
 * Each manifest message (`__MSG_<name>__` in wxt.config.ts), its catalog key,
 * and the note the stores' translators see.
 */
const MANIFEST_MESSAGES = [
  {
    name: "extName",
    key: "name",
    description: "The extension's name. Keep it as Teak in every language.",
  },
  {
    name: "extDescription",
    key: "description",
    description:
      "The extension's description in the browser's extension list and store.",
  },
  {
    name: "saveCommand",
    key: "saveCommand",
    description:
      "The keyboard shortcut's name in the browser's extension shortcuts settings.",
  },
  {
    name: "actionTitle",
    key: "actionTitle",
    description:
      "The toolbar button's tooltip before Teak checks the page. Keep it short.",
  },
] as const;

export const localesFile = (locale: string): string =>
  `apps/extension/public/_locales/${locale}/messages.json`;

export class ManifestTextInvalid extends Data.TaggedError(
  "ManifestTextInvalid"
)<{ readonly message: string }> {}

export const renderExtensionLocales = Effect.fn("renderExtensionLocales")(
  function* () {
    const files = new Map<string, string>();
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = flattenCatalog(
        // The catalog's own shape is checked by packages/i18n's tests.
        (yield* readJsonc(
          join(ROOT, `packages/i18n/messages/${locale}.json`)
        )) as Parameters<typeof flattenCatalog>[0]
      );
      const messages: Record<string, { description: string; message: string }> =
        {};
      for (const { name, key, description } of MANIFEST_MESSAGES) {
        const message = catalog.get(PREFIX + key);
        if (!message) {
          return yield* new ManifestTextInvalid({
            message: `${locale} has no ${PREFIX}${key}`,
          });
        }
        // Browsers read `$name$` placeholders, not ICU's `{name}`.
        if (/[{}$]/.test(message)) {
          return yield* new ManifestTextInvalid({
            message: `${locale} ${PREFIX}${key}: manifest text can't have placeholders`,
          });
        }
        messages[name] = { message, description };
      }
      files.set(
        localesFile(extensionLocaleDir(locale)),
        `${JSON.stringify(messages, null, 2)}\n`
      );
    }
    return files;
  }
);
