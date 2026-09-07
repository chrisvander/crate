// @vitest-environment node
import { DbClient } from "@tanstack/db"
import { QueryClient } from "@tanstack/query-core"
import { expect, it } from "vitest"
import { actions as server } from "../test/astro-actions"
import { filesCollection } from "./actions"

it("renders an empty server collection without accessing window or calling browser actions", async () => {
  const db = new DbClient({ queryClient: new QueryClient() })
  try {
    const collection = db.collection(filesCollection)
    await collection.preload()
    expect(collection.toArray).toEqual([])
    expect(server.files.list.orThrow).not.toHaveBeenCalled()
  } finally {
    await db.cleanup()
  }
})
