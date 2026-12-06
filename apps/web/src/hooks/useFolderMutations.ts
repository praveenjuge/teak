import { useMutation } from "@tanstack/react-query";
import { api } from "@teak/shared/appApi";
import { appMutation } from "@/lib/appQueries";
import { folderQueries } from "@/lib/queries/folders";
import type { FolderSummary } from "../lib/folders";

/**
 * The web app's only bindings of the folder mutations. A rename, a color or
 * a delete shows in every folder list before the server answers.
 */

const updateFolder = appMutation(api.folders.updateFolder, {
  optimistic: (client, { color, folderId, name }) => {
    if (color === undefined && name === undefined) {
      return;
    }
    client.setQueryData(folderQueries.list().queryKey, (current) =>
      current?.map((folder: FolderSummary) =>
        folder._id === folderId
          ? {
              ...folder,
              ...(color === undefined ? {} : { color: color ?? undefined }),
              ...(name === undefined ? {} : { name: name.trim() }),
            }
          : folder
      )
    );
  },
});

const deleteFolder = appMutation(api.folders.deleteFolder, {
  optimistic: (client, { folderId }) => {
    client.setQueryData(folderQueries.list().queryKey, (current) =>
      current?.filter((folder: FolderSummary) => folder._id !== folderId)
    );
  },
});

export const useCreateFolder = () =>
  useMutation(appMutation(api.folders.createFolder)).mutateAsync;

export const useUpdateFolder = () => useMutation(updateFolder).mutateAsync;

export const useDeleteFolder = () => useMutation(deleteFolder).mutateAsync;

export const useRestoreFolder = () =>
  useMutation(appMutation(api.folders.restoreFolder)).mutateAsync;
