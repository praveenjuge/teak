import { getCardById, listFolders, listTags } from "./api";
import { teakAtom, teakAtomFamily } from "./atoms";

/** Every folder, as the folder views and the folder picker read it. */
export const foldersAtom = teakAtom(listFolders);

/** Every tag with its card count. */
export const tagsAtom = teakAtom(listTags);

/** One card as the single-card read has it, with its `[[` links. */
export const cardAtom = teakAtomFamily((cardId: string) => getCardById(cardId));
