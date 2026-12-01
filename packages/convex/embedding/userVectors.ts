import { vectorNamespaceForUser } from "@teak/files-protocol";
import { getR2KeyPrefix } from "../storage/r2Keys";

export const userVectorNamespace = (userId: string): string | null =>
  vectorNamespaceForUser(`${getR2KeyPrefix()}${userId}`);
