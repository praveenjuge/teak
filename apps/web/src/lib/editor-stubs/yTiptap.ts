import { PluginKey } from "@tiptap/pm/state";

/**
 * Stand-in for `@tiptap/y-tiptap` (see vite.config.ts). Tiptap's drag
 * handle imports it, with Yjs and lib0, for real-time collaborative
 * editing, which Teak doesn't use: about 30 KB gz in the note editor.
 * No plugin of the editor uses this key, so the drag handle finds no Yjs
 * state and takes its plain ProseMirror path, as it does with the real one.
 */
export const ySyncPluginKey = new PluginKey("y-sync");

export const absolutePositionToRelativePosition = () => null;

export const relativePositionToAbsolutePosition = () => null;
