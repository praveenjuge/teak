import { useMutation } from "@tanstack/react-query";
import type { V1Input } from "@teak/shared/publicApiOperations";
import { useCallback } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { folderQueries } from "@/lib/queries/folders";

/**
 * The web app's only bindings of the folder writes. A rename, a color or
 * a delete shows in every folder list before the server answers.
 */

type FolderPatch = V1Input<"updateFolder">["body"];

const updateFolder = v1Mutation("updateFolder", {
  optimistic: (client, { body: { color, name }, params: { folderId } }) => {
    if (color === undefined && name === undefined) {
      return;
    }
    client.setQueryData(folderQueries.list().queryKey, (current) =>
      current
        ? {
            ...current,
            items: current.items.map((folder) =>
              folder.id === folderId
                ? {
                    ...folder,
                    ...(color === undefined ? {} : { color }),
                    ...(name === undefined ? {} : { name: name.trim() }),
                  }
                : folder
            ),
          }
        : current
    );
  },
});

const deleteFolder = v1Mutation("deleteFolder", {
  optimistic: (client, { params: { folderId } }) => {
    client.setQueryData(folderQueries.list().queryKey, (current) =>
      current
        ? {
            ...current,
            items: current.items.filter((folder) => folder.id !== folderId),
          }
        : current
    );
  },
});

const createFolder = v1Mutation("createFolder");
const restoreFolder = v1Mutation("restoreFolder");
const undoFolderRuleRun = v1Mutation("undoFolderRuleRun");

export const useCreateFolder = () => {
  const { mutateAsync } = useMutation(createFolder);
  return useCallback(
    (body: V1Input<"createFolder">["body"]) => mutateAsync({ body }),
    [mutateAsync]
  );
};

export const useUpdateFolder = () => {
  const { mutateAsync } = useMutation(updateFolder);
  return useCallback(
    ({ folderId, ...body }: FolderPatch & { folderId: string }) =>
      mutateAsync({ params: { folderId }, body }),
    [mutateAsync]
  );
};

export const useDeleteFolder = () => {
  const { mutateAsync } = useMutation(deleteFolder);
  return useCallback(
    (params: { folderId: string }) => mutateAsync({ params }),
    [mutateAsync]
  );
};

export const useRestoreFolder = () => {
  const { mutateAsync } = useMutation(restoreFolder);
  return useCallback(
    (params: { folderId: string }) => mutateAsync({ params }),
    [mutateAsync]
  );
};

export const useUndoFolderRuleRun = () => {
  const { mutateAsync } = useMutation(undoFolderRuleRun);
  return useCallback(
    (params: { folderId: string; runId: string }) => mutateAsync({ params }),
    [mutateAsync]
  );
};
