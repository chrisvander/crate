// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import { actions as server } from "../test/astro-actions"
import { createFileActions, filesCollection } from "./actions"
import { DbClient } from "@tanstack/db"
import { QueryClient } from "@tanstack/query-core"
import { file } from "../test/fixtures"
const it = test.extend<{ db: DbClient }>({
  db: async ({ task: _task }, use) => {
    const db = new DbClient({
      queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    })
    await use(db)
    await db.cleanup()
  },
})
const setup = async (db: DbClient) => {
  server.files.list.orThrow.mockResolvedValue({ files: [file()] })
  const collection = db.collection(filesCollection)
  await collection.preload()
  return { collection, actions: createFileActions(collection) }
}
afterEach(() => vi.resetAllMocks())
it("sends the selected revision rather than trusting client metadata", async ({ db }) => {
  const { collection, actions } = await setup(db)
  const entry = file()
  server.files.rename.orThrow.mockResolvedValue(
    file({ name: "Renamed.txt", revision: "revision-two" }),
  )
  server.files.list.orThrow.mockResolvedValue({
    files: [file({ name: "Renamed.txt", revision: "revision-two" })],
  })
  await actions.rename(entry, "Renamed.txt").isPersisted.promise
  expect(server.files.rename.orThrow).toHaveBeenCalledWith({
    id: entry.id,
    revision: entry.revision,
    name: "Renamed.txt",
  })
  await vi.waitFor(() => expect(collection.get(entry.id)?.revision).toBe("revision-two"))
})
it("uploads each file as form data with its filename and parent", async ({ db }) => {
  const { actions } = await setup(db)
  server.files.upload.orThrow.mockResolvedValue(file({ id: "uploaded", parentId: "folder" }))
  const content = new File(["hello"], "notes.txt", { type: "text/plain" })
  await actions.upload(content, "folder").isPersisted.promise
  const form = server.files.upload.orThrow.mock.calls[0]![0] as FormData
  expect(form.get("parentId")).toBe("folder")
  expect((form.get("file") as File).name).toBe("notes.txt")
  expect((form.get("file") as File).type).toBe("text/plain")
})

it("shows a rename immediately and rolls it back when the PDS rejects it", async ({ db }) => {
  const { collection, actions } = await setup(db)
  const { promise, reject } = Promise.withResolvers<ReturnType<typeof file>>()
  server.files.rename.orThrow.mockReturnValue(promise)
  const saving = actions.rename(file(), "Renamed.txt").isPersisted.promise
  expect(collection.get(file().id)?.name).toBe("Renamed.txt")
  reject(new Error("Revision conflict"))
  await expect(saving).rejects.toThrow("Revision conflict")
  expect(collection.get(file().id)?.name).toBe("Notes.txt")
})
it("replaces a temporary creation with the PDS record and revision", async ({ db }) => {
  const { collection, actions } = await setup(db)
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof file>>()
  server.files.create.orThrow.mockReturnValue(promise)
  const saving = actions.create("Folder", "directory").isPersisted.promise
  expect(collection.toArray.some((entry) => entry.id.startsWith("pending:"))).toBe(true)
  const created = file({
    id: "new-folder",
    name: "Folder",
    kind: "directory",
    revision: "confirmed",
  })
  server.files.list.orThrow.mockResolvedValue({ files: [file(), created] })
  resolve(created)
  await saving
  expect(collection.toArray.some((entry) => entry.id.startsWith("pending:"))).toBe(false)
  await vi.waitFor(() => expect(collection.get("new-folder")?.revision).toBe("confirmed"))
})
it("keeps successfully uploaded files when a later upload fails", async ({ db }) => {
  const { collection, actions } = await setup(db)
  server.files.upload.orThrow
    .mockResolvedValueOnce(file({ id: "uploaded", name: "one.txt" }))
    .mockRejectedValueOnce(new Error("Upload failed"))
  server.files.list.orThrow.mockResolvedValue({
    files: [file(), file({ id: "uploaded", name: "one.txt" })],
  })
  const first = actions.upload(new File(["1"], "one.txt"))
  const second = actions.upload(new File(["2"], "two.txt"))
  await first.isPersisted.promise
  await expect(second.isPersisted.promise).rejects.toThrow("Upload failed")
  expect(collection.get("uploaded")?.name).toBe("one.txt")
  expect(collection.toArray.some((entry) => entry.id.startsWith("pending:"))).toBe(false)
})

it("rolls back a rejected delete and removes a confirmed delete", async ({ db }) => {
  const { collection, actions } = await setup(db)
  server.files.trash.orThrow.mockRejectedValueOnce(new Error("Conflict"))
  await expect(actions.trash(file()).isPersisted.promise).rejects.toThrow("Conflict")
  expect(collection.has(file().id)).toBe(true)
  server.files.trash.orThrow.mockResolvedValue(file({ trashedAt: new Date().toISOString() }))
  server.files.list.orThrow.mockResolvedValue({
    files: [file({ trashedAt: new Date().toISOString() })],
  })
  await actions.trash(file()).isPersisted.promise
  await vi.waitFor(() => expect(collection.get(file().id)?.trashedAt).toBeTruthy())
})
it("does not apply an old account’s in-flight write to a new account", async ({ db }) => {
  const { actions } = await setup(db)
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof file>>()
  server.files.rename.orThrow.mockReturnValue(promise)
  const saving = actions.rename(file(), "Renamed.txt").isPersisted.promise
  await db.cleanup()
  const next = new DbClient({ queryClient: new QueryClient() })
  try {
    server.files.list.orThrow.mockResolvedValue({ files: [file({ name: "Other account" })] })
    const other = next.collection(filesCollection)
    await other.preload()
    resolve(file({ name: "Renamed.txt" }))
    await saving
    expect(other.get(file().id)?.name).toBe("Other account")
  } finally {
    await next.cleanup()
  }
})
it("ignores a stale refresh that began before a confirmed mutation", async ({ db }) => {
  const { collection, actions } = await setup(db)
  const { promise, resolve } = Promise.withResolvers<{ files: ReturnType<typeof file>[] }>()
  server.files.list.orThrow
    .mockReturnValueOnce(promise)
    .mockResolvedValue({ files: [file({ name: "Renamed.txt", revision: "latest" })] })
  const refreshing = collection.utils.refetch()
  server.files.rename.orThrow.mockResolvedValue(file({ name: "Renamed.txt", revision: "latest" }))
  await actions.rename(file(), "Renamed.txt").isPersisted.promise
  resolve({ files: [file()] })
  await refreshing
  expect(collection.get(file().id)?.revision).toBe("latest")
})
