import { describe, expect, it } from "vitest"
import { CID } from "multiformats/cid"
import { sha256 } from "multiformats/hashes/sha2"
import { createDrive } from "./index"
import { FILE, NAME, VERSION, type PdsFetch } from "./model"
import { byteRange } from "./content"

const did = "did:plc:test"
const cid = async (value: unknown) =>
  CID.createV1(
    0x55,
    await sha256.digest(new TextEncoder().encode(JSON.stringify(value))),
  ).toString()
function repository() {
  const records = new Map<string, { cid: string; value: Record<string, unknown> }>()
  const batches: unknown[][] = []
  let exists = false
  const fetch: PdsFetch = async (path, init) => {
    const url = new URL(path, "https://pds.test")
    const method = url.pathname.split("/").at(-1)
    const key = `${url.searchParams.get("collection")}/${url.searchParams.get("rkey")}`
    if (method === "com.atproto.simplespace.getSpace")
      return exists
        ? Response.json({
            uri: `at://${did}/space/network.crate.drive/self`,
            readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
            writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
            appAccess: { $type: "com.atproto.simplespace.defs#open" },
          })
        : Response.json({ error: "SpaceNotFound" }, { status: 404 })
    if (method === "com.atproto.simplespace.createSpace") {
      expect(JSON.parse(String(init?.body))).toEqual({
        type: "network.crate.drive",
        skey: "self",
        readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
        writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
        appAccess: { $type: "com.atproto.simplespace.defs#open" },
      })
      exists = true
      return Response.json({})
    }
    if (method === "com.atproto.space.getRecord")
      return records.has(key)
        ? Response.json(records.get(key))
        : Response.json({ error: "RecordNotFound" }, { status: 404 })
    if (method === "com.atproto.space.listRecords")
      return Response.json({
        records: [...records]
          .filter(([key]) => key.startsWith(url.searchParams.get("collection") + "/"))
          .map(([key, data]) => ({ rkey: key.slice(key.indexOf("/") + 1), ...data })),
      })
    if (method === "com.atproto.space.applyWrites") {
      const { writes } = JSON.parse(String(init?.body))
      const next = new Map(records)
      for (const write of writes) {
        const key = `${write.collection}/${write.rkey}`
        if (write.$type.endsWith("#create") && next.has(key))
          return Response.json(
            { error: "RecordAlreadyExists", message: "Record already exists" },
            { status: 409 },
          )
        if (write.$type.endsWith("#delete")) next.delete(key)
        else next.set(key, { cid: await cid(write.value), value: write.value })
      }
      records.clear()
      for (const [key, value] of next) records.set(key, value)
      batches.push(writes)
      return Response.json({})
    }
    throw new Error(`Unexpected RPC ${method}`)
  }
  return { drive: createDrive(fetch, did), records, batches, fetch }
}
describe("private drive mutations", () => {
  it("creates a folder and its filename reservation atomically", async () => {
    const { drive, batches, records } = repository()
    const folder = await drive.create("Documents", "directory")
    expect(folder.uri).toContain(`/space/network.crate.drive/self/${did}/${FILE}/`)
    expect(batches[0]).toHaveLength(2)
    expect([...records.keys()].some((key) => key.startsWith(NAME))).toBe(true)
    await expect(drive.create("Documents", "directory")).rejects.toMatchObject({ status: 409 })
    expect((await drive.list()).files).toHaveLength(1)
  })
  it("snapshots the old revision and rejects stale edits", async () => {
    const { drive, records } = repository()
    const folder = await drive.create("Before", "directory")
    const renamed = await drive.rename(folder.id, folder.revision, "After")
    expect(renamed.revision).not.toBe(folder.revision)
    expect(records.get(`${VERSION}/${folder.id}.${folder.revision}`)?.value.record).toMatchObject({
      name: "Before",
    })
    await expect(drive.rename(folder.id, folder.revision, "Stale")).rejects.toMatchObject({
      status: 409,
    })
    expect((await drive.get(folder.id)).name).toBe("After")
  })
  it("allows only one concurrent writer of a revision", async () => {
    const { drive } = repository()
    const folder = await drive.create("Before", "directory")
    // The real PDS applies transactions serially. Delay both reads until they have observed the same head.
    const results = await Promise.allSettled([
      drive.rename(folder.id, folder.revision, "One"),
      drive.rename(folder.id, folder.revision, "Two"),
    ])
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
  })
  it("rolls back a rename when the destination name is reserved", async () => {
    const { drive, records } = repository()
    const source = await drive.create("Source", "directory")
    await drive.create("Taken", "directory")
    await expect(drive.rename(source.id, source.revision, "Taken")).rejects.toMatchObject({
      status: 409,
    })
    expect(await drive.get(source.id)).toEqual(source)
    expect(records.has(`${VERSION}/${source.id}.${source.revision}`)).toBe(false)
  })
  it("preserves parent validation and restores prior names", async () => {
    const { drive } = repository()
    const parent = await drive.create("Parent", "directory")
    const child = await drive.create("Child", "directory", parent.id)
    const renamed = await drive.rename(child.id, child.revision, "Renamed")
    const restored = await drive.restoreVersion(
      child.id,
      renamed.revision,
      `${child.id}.${child.revision}`,
    )
    expect(restored.name).toBe("Child")
    await drive.trash(parent.id, parent.revision)
    await expect(drive.rename(child.id, restored.revision, "Blocked")).rejects.toMatchObject({
      status: 409,
    })
  })
  it("duplicates directory trees with new parent IDs in one transaction", async () => {
    const { drive, batches } = repository()
    const folder = await drive.create("Source", "directory")
    await drive.create("Child", "directory", folder.id)
    const copy = await drive.duplicate(folder.id, folder.revision, "Copy")
    const children = (await drive.list()).files.filter((file) => file.parentId === copy.id)
    expect(children.map((child) => child.name)).toEqual(["Child"])
    expect(children[0]?.parentId).toBe(copy.id)
    expect(batches.at(-1)).toHaveLength(4)
  })
  it("identifies a missing space policy before uploading any file bytes", async () => {
    const requests: string[] = []
    const fetch: PdsFetch = async (path) => {
      requests.push(new URL(path, "https://pds.test").pathname)
      return Response.json({
        uri: `at://${did}/space/network.crate.drive/self`,
        appAccess: { $type: "com.atproto.simplespace.defs#open" },
      })
    }
    await expect(
      createDrive(fetch, did).create("test.txt", "file", undefined, new Blob(["hello"])),
    ).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("malformed space information (readPolicy:"),
    })
    expect(requests).toEqual(["/xrpc/com.atproto.simplespace.getSpace"])
  })
  it.each(["readPolicy", "writePolicy"])(
    "rejects a public %s before uploading bytes",
    async (policy) => {
      const requests: string[] = []
      const fetch: PdsFetch = async (path) => {
        requests.push(new URL(path, "https://pds.test").pathname)
        return Response.json({
          uri: `at://${did}/space/network.crate.drive/self`,
          readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
          writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
          appAccess: { $type: "com.atproto.simplespace.defs#open" },
          [policy]: { $type: "com.atproto.simplespace.defs#publicPolicy" },
        })
      }
      await expect(
        createDrive(fetch, did).create("test.txt", "file", undefined, new Blob(["hello"])),
      ).rejects.toMatchObject({ status: 403 })
      expect(requests).toEqual(["/xrpc/com.atproto.simplespace.getSpace"])
    },
  )
  it("uploads file bytes and reads back their metadata", async () => {
    const repo = repository()
    const content = new Blob(["hello"], { type: "text/plain" })
    const blobCid = CID.createV1(
      0x55,
      await sha256.digest(new Uint8Array(await content.arrayBuffer())),
    ).toString()
    const blob = {
      $type: "blob",
      ref: { $link: blobCid },
      mimeType: content.type,
      size: content.size,
    }
    const fetch: PdsFetch = async (path, init) => {
      if (!path.endsWith("uploadBlob")) return repo.fetch(path, init)
      expect(init?.headers).toEqual({ "Content-Type": "text/plain" })
      expect(new TextDecoder().decode(init?.body as Uint8Array)).toBe("hello")
      return Response.json({ blob })
    }
    const drive = createDrive(fetch, did)
    const file = await drive.create("test.txt", "file", undefined, content)
    expect(file).toMatchObject({
      name: "test.txt",
      kind: "file",
      size: 5,
      blob: { cid: blobCid, mimeType: "text/plain", size: 5 },
    })
    expect(await drive.get(file.id)).toEqual(file)
    expect((await drive.list()).files).toEqual([file])
  })
  it("rejects mismatched uploaded bytes before creating a file record", async () => {
    const repo = repository()
    const fetch: PdsFetch = async (path, init) =>
      path.endsWith("uploadBlob")
        ? Response.json({
            blob: {
              $type: "blob",
              ref: { $link: await cid("wrong") },
              mimeType: "text/plain",
              size: 5,
            },
          })
        : repo.fetch(path, init)
    await expect(
      createDrive(fetch, did).create("test.txt", "file", undefined, new Blob(["hello"])),
    ).rejects.toMatchObject({ status: 502 })
    expect(repo.records.size).toBe(0)
  })
})

it("preserves bounded single-range downloads", () => {
  expect(byteRange("bytes=1-3", 5)).toEqual([1, 4])
  expect(byteRange("bytes=-2", 5)).toEqual([3, 5])
  expect(byteRange("bytes=2-", 5)).toEqual([2, 5])
  for (const header of ["bytes=-0", "bytes=0-0", "bytes=999999999999999999-", "bytes=0-1,3-4"])
    expect(byteRange(header, 0)).toBeUndefined()
  expect(byteRange("bytes=5-", 5)).toBeUndefined()
})
