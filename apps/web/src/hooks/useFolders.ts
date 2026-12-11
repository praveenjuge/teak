import { useQuery } from "@/lib/appStore";
import { folderQueries } from "@/lib/queries/folders";
import type { FolderSummary } from "../lib/folders";

export function useFolders(): FolderSummary[] | undefined {
  return useQuery(folderQueries.list()).data;
}
