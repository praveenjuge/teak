import type { V1Input } from "@teak/api/operations";
import { useCallback } from "react";
import { v1Mutation } from "@/lib/appQueries";
import { useMutation } from "@/lib/appStore";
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
  const { run } = useMutation(createFolder);
  return useCallback(
    (body: V1Input<"createFolder">["body"]) => run({ body }),
    [run]
  );
};

export const useUpdateFolder = () => {
  const { run } = useMutation(updateFolder);
  return useCallback(
    ({ folderId, ...body }: FolderPatch & { folderId: string }) =>
      run({ params: { folderId }, body }),
    [run]
  );
};

export const useDeleteFolder = () => {
  const { run } = useMutation(deleteFolder);
  return useCallback((params: { folderId: string }) => run({ params }), [run]);
};

export const useRestoreFolder = () => {
  const { run } = useMutation(restoreFolder);
  return useCallback((params: { folderId: string }) => run({ params }), [run]);
};

export const useUndoFolderRuleRun = () => {
  const { run } = useMutation(undoFolderRuleRun);
  return useCallback(
    (params: { folderId: string; runId: string }) => run({ params }),
    [run]
  );
};
