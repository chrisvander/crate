// @vitest-environment jsdom
import { DbClient, useLiveQuery } from "@tanstack/react-db"
import { useState } from "preact/hooks"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/preact"
import { afterEach, expect, test, vi } from "vitest"
import { actions as server } from "../test/astro-actions"
import { file } from "../test/fixtures"
import { createFileActions, filesCollection } from "./actions"
import { QueryClient } from "@tanstack/query-core"
const it = test.extend<{ db: DbClient }>({
  db: async ({ task: _task }, use) => {
    const db = new DbClient({
      queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    })
    await use(db)
    await db.cleanup()
  },
})
const getCollection = (db: DbClient) => db.collection(filesCollection)
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})
function Harness({ db }: { db: DbClient }) {
  const collection = getCollection(db)
  const actions = createFileActions(collection)
  const refresh = collection.utils.refetch
  const { data: files, isLoading: loading } = useLiveQuery(collection)
  return (
    <>
      <span>{loading ? "Loading" : files.map((entry) => entry.name).join(",")}</span>
      <button onClick={() => void refresh()}>Refresh</button>
      <button onClick={() => void actions.rename(file(), "Renamed.txt").isPersisted.promise}>
        Rename
      </button>
    </>
  )
}
it("refetches authoritative records after an Astro mutation", async ({ db }) => {
  const renamed = file({ name: "Renamed.txt" })
  server.files.list.orThrow
    .mockResolvedValueOnce({ files: [file()] })
    .mockResolvedValue({ files: [renamed] })
  server.files.rename.orThrow.mockResolvedValue(renamed)
  render(<Harness db={db} />)
  await screen.findByText("Notes.txt")
  fireEvent.click(screen.getByText("Rename"))
  await screen.findByText("Renamed.txt")
  await waitFor(() => expect(server.files.list.orThrow).toHaveBeenCalledTimes(2))
})
it("refreshes stable record IDs", async ({ db }) => {
  server.files.list.orThrow
    .mockResolvedValueOnce({ files: [file()] })
    .mockResolvedValue({ files: [file({ name: "Updated.txt" })] })
  render(<Harness db={db} />)
  await screen.findByText("Notes.txt")
  fireEvent.click(screen.getByText("Refresh"))
  await screen.findByText("Updated.txt")
})
it("accepts an optimistic edit before persistence and reports a later rollback", async ({ db }) => {
  const { promise, reject } = Promise.withResolvers<ReturnType<typeof file>>()
  server.files.list.orThrow.mockResolvedValue({ files: [file()] })
  server.files.rename.orThrow.mockReturnValue(promise)
  function Editor() {
    const collection = getCollection(db)
    const actions = createFileActions(collection)
    const [error, setError] = useState<Error | null>(null)
    const { data: files } = useLiveQuery(collection)
    const [editing, setEditing] = useState(true)
    return (
      <>
        <span>{files.map((entry) => entry.name).join(",")}</span>
        {editing && (
          <button
            onClick={async () => {
              actions.rename(file(), "Renamed.txt").isPersisted.promise.catch(setError)
              setEditing(false)
            }}
          >
            Save
          </button>
        )}
        {error && <p role="alert">{error.message}</p>}
      </>
    )
  }
  render(<Editor />)
  await screen.findByText("Notes.txt")
  fireEvent.click(screen.getByText("Save"))
  await screen.findByText("Renamed.txt")
  await waitFor(() => expect(screen.queryByText("Save")).toBeNull())
  reject(new Error("Revision conflict"))
  await screen.findByText("Notes.txt")
  expect((await screen.findByRole("alert")).textContent).toBe("Revision conflict")
})
it("finishes loading an empty directory through DB status", async ({ db }) => {
  server.files.list.orThrow.mockResolvedValue({ files: [] })
  render(<Harness db={db} />)
  await waitFor(() => expect(screen.queryByText("Loading")).toBeNull())
})
it("recovers a failed initial load without recreating the collection", async ({ db }) => {
  server.files.list.orThrow
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ files: [file()] })
  function Directory() {
    const collection = getCollection(db)
    const refresh = collection.utils.refetch
    const { data, isLoading, isError } = useLiveQuery(collection)
    const loadError = isError ? collection.utils.lastError : undefined
    return (
      <>
        {isLoading && <p>Loading</p>}
        {isError && <p role="alert">{String(loadError)}</p>}
        <span>{data.map((entry) => entry.name).join(",")}</span>
        <button onClick={() => void refresh()}>Retry</button>
      </>
    )
  }
  render(<Directory />)
  await screen.findByRole("alert")
  await waitFor(() => expect(screen.queryByText("Loading")).toBeNull())
  fireEvent.click(screen.getByText("Retry"))
  await screen.findByText("Notes.txt")
  expect(screen.queryByRole("alert")).toBeNull()
})
it("loads lazily and reuses the collection within one client", async ({ db }) => {
  server.files.list.orThrow.mockResolvedValue({ files: [file()] })
  const collection = getCollection(db)
  expect(server.files.list.orThrow).not.toHaveBeenCalled()
  expect(getCollection(db)).toBe(collection)
  await Promise.all([collection.preload(), getCollection(db).preload()])
  expect(server.files.list.orThrow).toHaveBeenCalledTimes(1)
})
it("isolates identical descriptors in separate account clients", async ({ db }) => {
  const other = new DbClient({
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  })
  try {
    server.files.list.orThrow
      .mockResolvedValueOnce({ files: [file()] })
      .mockResolvedValueOnce({ files: [file({ id: "other", name: "Other account" })] })
    const first = getCollection(db)
    const second = other.collection(filesCollection)
    await first.preload()
    await second.preload()
    expect(first.has("other")).toBe(false)
    expect(second.has(file().id)).toBe(false)
  } finally {
    await other.cleanup()
  }
})
it("lets DB collect an unused collection and load it again on demand", async ({ db }) => {
  server.files.list.orThrow.mockResolvedValue({ files: [file()] })
  const collection = getCollection(db)
  const subscription = collection.subscribeChanges(() => {})
  await collection.preload()
  vi.useFakeTimers()
  try {
    subscription.unsubscribe()
    await vi.advanceTimersByTimeAsync(301000)
    expect(collection.status).toBe("cleaned-up")
    const next = getCollection(db)
    await next.preload()
    expect(next.get(file().id)?.name).toBe("Notes.txt")
    expect(server.files.list.orThrow).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
