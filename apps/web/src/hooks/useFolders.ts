import { useQuery } from "@tanstack/react-query";
import { folderQueries } from "@/lib/queries/folders";
import type { FolderSummary } from "../lib/folders";

export function useFolders(): FolderSummary[] | undefined {
  return useQuery(folderQueries.list()).data;
}
