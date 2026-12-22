import { v1Mutation } from "@/lib/appQueries";
import { folderQueries } from "@/lib/queries/folders";

export const updateFolder = v1Mutation("updateFolder", {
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

export const deleteFolder = v1Mutation("deleteFolder", {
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

export const createFolder = v1Mutation("createFolder");
export const restoreFolder = v1Mutation("restoreFolder");
export const undoFolderRuleRun = v1Mutation("undoFolderRuleRun");
