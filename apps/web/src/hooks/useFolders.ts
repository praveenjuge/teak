import { api } from "@teak/shared/appApi";
import { useQuery } from "@/lib/queryHooks";
import type { FolderSummary } from "../lib/folders";

export function useFolders(): FolderSummary[] | undefined {
  return useQuery(api.folders.listFolders, {});
}
