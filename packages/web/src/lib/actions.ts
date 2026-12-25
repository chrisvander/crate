import {
  collectionOptions,
  createOptimisticAction,
  type Collection,
  type DbClient,
} from "@tanstack/db"
import type { QueryClient } from "@tanstack/query-core"
import { queryCollectionOptions, type QueryCollectionUtils } from "@tanstack/query-db-collection"
import { actions as server } from "astro:actions"
import type { FileEntry } from "./api"

export const filesCollection = collectionOptions("files", (client) =>
  queryCollectionOptions({
    queryClient: client.requireDependency<QueryClient>("queryClient"),
    queryKey: ["files"],
    queryFn:
      typeof window !== "undefined"
        ? async () => (await server.files.list.orThrow()).files
        : () => [],
    getKey: (file) => file.id,
    onInsert: async ({ transaction }) => {
      await Promise.all(
        transaction.mutations.map(({ modified }) =>
          server.files.create.orThrow({
            name: modified.name,
            kind: modified.kind,
            parentId: modified.parentId,
          }),
        ),
      )
    },
    onUpdate: async ({ transaction }) => {
      await Promise.all(
        transaction.mutations.map(({ original, modified }) =>
          server.files.rename.orThrow({
            id: original.id,
            revision: original.revision,
            name: modified.name,
          }),
        ),
      )
    },
    onDelete: async ({ transaction }) => {
      await Promise.all(
        transaction.mutations.map(({ original }) =>
          server.files.trash.orThrow({ id: original.id, revision: original.revision }),
        ),
      )
    },
  }),
)

type Files = Collection<FileEntry, string, QueryCollectionUtils<FileEntry, string>>

export function getFilesCollection(client: DbClient) {
  return client.collection<FileEntry, string, QueryCollectionUtils<FileEntry, string>>(
    filesCollection,
  )
}

export function makeDraft(
  name: string,
  kind: FileEntry["kind"],
  parentId?: string,
  size = 0,
): FileEntry {
  const now = new Date().toISOString()
  return {
    id: `pending:${crypto.randomUUID()}`,
    uri: "",
    revision: "",
    name,
    kind,
    parentId,
    size,
    createdAt: now,
    updatedAt: now,
  }
}

export function createFileActions(collection: Files) {
  const insert = createOptimisticAction<{ file: FileEntry; persist: () => Promise<FileEntry> }>({
    onMutate: ({ file }) => {
      collection.insert(file)
    },
    mutationFn: async ({ persist }) => {
      await persist()
      await collection.utils.refetch()
    },
  })

  return {
    create: (name: string, kind: FileEntry["kind"], parentId?: string) =>
      collection.insert(makeDraft(name, kind, parentId)),
    rename: (file: FileEntry, name: string) =>
      collection.update(file.id, (entry) => {
        entry.name = name
      }),
    trash: (file: FileEntry) => collection.delete(file.id),
    duplicate: (file: FileEntry, name: string) =>
      insert({
        file: makeDraft(name, file.kind, file.parentId, file.size),
        persist: () =>
          server.files.duplicate.orThrow({
            id: file.id,
            revision: file.revision,
            name,
            parentId: file.parentId,
          }),
      }),
    upload: (file: File, parentId?: string) =>
      insert({
        file: makeDraft(file.name, "file", parentId, file.size),
        persist: () => {
          const form = new FormData()
          form.set("file", file)
          if (parentId) form.set("parentId", parentId)
          return server.files.upload.orThrow(form)
        },
      }),
  }
}
