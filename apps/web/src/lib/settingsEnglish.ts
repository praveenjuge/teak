import { englishMessages, type Messages } from "@teak/shared/i18n";

/**
 * The English words only Settings shows, kept out of the first load. A module
 * that shows them imports this file for its side effect. The web build fills
 * `later` in (scripts/precompileMessagesPlugin.ts); everywhere else
 * `englishMessages` has them already.
 */
const later: Partial<Messages["settings"]> = {};

Object.assign(englishMessages.settings, later);
