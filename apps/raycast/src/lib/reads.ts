import { listFolders, listTags } from "./api";
import { teakAtom } from "./atoms";

/** Every folder, as the folder views and the folder picker read it. */
export const foldersAtom = teakAtom(listFolders);

/** Every tag with its card count. */
export const tagsAtom = teakAtom(listTags);
