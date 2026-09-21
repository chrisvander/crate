import type { FileEntry } from "../../api"
import type { PdsFetch } from "./model"
import { driveContext } from "./pds"
import { getFile, listFiles, fileEntry } from "./files"
import { download } from "./content"
import * as operations from "./operations"

export function createDrive(fetch: PdsFetch, did: string) {
  const context = driveContext(fetch, did)
  return {
    space: context.space,
    get: async (id: string) => fileEntry(context, await getFile(context, id)),
    list: async () => ({
      files: (await listFiles(context)).map((file) => fileEntry(context, file)),
    }),
    create: (name: string, kind: FileEntry["kind"], parentId?: string, file?: Blob) =>
      operations.create(context, name, kind, parentId, file),
    rename: (id: string, revision: string, name: string) =>
      operations.rename(context, id, revision, name),
    trash: (id: string, revision: string, restore = false) =>
      operations.trash(context, id, revision, restore),
    replace: (id: string, revision: string, content: File) =>
      operations.replace(context, id, revision, content),
    duplicate: (id: string, revision: string, name: string, parentId?: string) =>
      operations.duplicate(context, id, revision, name, parentId),
    restoreVersion: (id: string, revision: string, versionId: string) =>
      operations.restoreVersion(context, id, revision, versionId),
    download: (id: string) => download(context, id),
  }
}
