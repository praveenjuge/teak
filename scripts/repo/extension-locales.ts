// Builds the browser extension's manifest strings
// (apps/extension/public/_locales/<locale>/messages.json) from the
// `extension.manifest` messages in packages/i18n, as apps/apple/scripts/i18n.ts
// does for the Safari extension. scripts/repo/generated-copies.ts writes them.
import { join } from "node:path";
import { flattenCatalog } from "../../packages/i18n/src/catalog";
import {
  extensionLocaleDir,
  SUPPORTED_LOCALES,
} from "../../packages/i18n/src/locales";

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

export const renderExtensionLocales = async (): Promise<
  Map<string, string>
> => {
  const files = new Map<string, string>();
  for (const locale of SUPPORTED_LOCALES) {
    const catalog = flattenCatalog(
      await Bun.file(join(ROOT, `packages/i18n/messages/${locale}.json`)).json()
    );
    const messages = Object.fromEntries(
      MANIFEST_MESSAGES.map(({ name, key, description }) => {
        const message = catalog.get(PREFIX + key);
        if (!message) {
          throw new Error(`${locale} has no ${PREFIX}${key}`);
        }
        // Browsers read `$name$` placeholders, not ICU's `{name}`.
        if (/[{}$]/.test(message)) {
          throw new Error(
            `${locale} ${PREFIX}${key}: manifest text can't have placeholders`
          );
        }
        return [name, { message, description }];
      })
    );
    files.set(
      localesFile(extensionLocaleDir(locale)),
      `${JSON.stringify(messages, null, 2)}\n`
    );
  }
  return files;
};
