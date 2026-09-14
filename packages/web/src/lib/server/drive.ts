import { z } from "astro/zod"
import { TID } from "@atproto/common-web"
import { isValidTid } from "@atproto/syntax"
import { CID } from "multiformats/cid"
import type { FileEntry } from "../api"

export const FILE = "network.crate.file"
export const VERSION = "network.crate.fileVersion"
export const NAME = "network.crate.fileName"
export const SPACE = "network.crate.drive"
export const MAX_BYTES = 1_073_741_824
export const idSchema = z.string().refine(isValidTid, "Invalid file ID")
export const cidSchema = z.string().refine((value) => {
  try {
    CID.parse(value)
    return true
  } catch {
    return false
  }
}, "Invalid CID")
export const nameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      value.trim().length > 0 &&
      ![".", ".."].includes(value) &&
      !value.includes("/") &&
      !value.includes("\\") &&
      !/\p{Cc}/u.test(value) &&
      new TextEncoder().encode(value).length <= 1024,
    "Invalid filename",
  )
const blobSchema = z.object({
  $type: z.literal("blob"),
  ref: z.object({ $link: cidSchema }),
  mimeType: z.string().min(1),
  size: z.number().int().min(0).max(MAX_BYTES),
})
const recordSchema = z
  .object({
    $type: z.literal(FILE),
    name: nameSchema,
    parentId: idSchema.optional(),
    isDirectory: z.boolean(),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
    trashedAt: z.iso.datetime({ offset: true }).optional(),
    blob: blobSchema.optional(),
  })
  .refine(
    (value) => (value.isDirectory ? !value.blob : !!value.blob),
    "Files require a blob; folders cannot contain one",
  )
type FileRecord = z.infer<typeof recordSchema>
type StoredFile = { id: string; revision: string; record: FileRecord }
type Write = { $type: string; collection: string; rkey: string; value?: unknown }
export type PdsFetch = (path: `/${string}`, init?: RequestInit) => Promise<Response>
export class DriveError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "",
  ) {
    super(message)
  }
}
export function personalSpace(did: string) {
  return { uri: `at://${did}/space/${SPACE}/self`, authorityDid: did, type: SPACE, key: "self" }
}
function parse<T>(schema: z.ZodType<T>, value: unknown, context = "record"): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`)
      .join("; ")
    throw new DriveError(502, `The PDS returned malformed ${context} (${details}).`)
  }
  return result.data
}
export async function responseData(response: Response): Promise<unknown> {
  if (response.ok) return response.json()
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string }
  const status =
    body.error === "RecordAlreadyExists"
      ? 409
      : ["RecordNotFound", "BlobNotFound"].includes(body.error ?? "")
        ? 404
        : ["MethodNotImplemented", "XRPCNotSupported", "NotImplemented"].includes(body.error ?? "")
          ? 503
          : response.status
  const message =
    body.error === "RecordAlreadyExists"
      ? "This revision or filename changed on another client. Refresh and retry."
      : status === 501 || status === 503
        ? "This PDS does not support the required private Spaces operation."
        : body.message || "The PDS request failed."
  throw new DriveError(status === 501 ? 503 : status, message, body.error)
}
export function createDrive(fetch: PdsFetch, did: string) {
  const space = personalSpace(did)
  const queryPath = (method: string, params: Record<string, string | number | undefined>) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value))
    return `/xrpc/${method}?${query}` as const
  }
  const query = async (method: string, params: Record<string, string | number | undefined>) =>
    responseData(await fetch(queryPath(method, params)))
  const procedure = async (method: string, body: unknown) =>
    responseData(
      await fetch(`/xrpc/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    )
  const params = { space: space.uri, repo: did }
  const getRecord = async (collection: string, rkey: string) =>
    parse(
      z.object({ cid: cidSchema, value: z.unknown() }),
      await query("com.atproto.space.getRecord", { ...params, collection, rkey }),
    )
  const get = async (id: string): Promise<StoredFile> => {
    const data = await getRecord(FILE, id)
    return { id, revision: data.cid, record: parse(recordSchema, data.value) }
  }
  const listRecords = async (collection: string) => {
    const records: { rkey: string; cid: string; value: unknown }[] = []
    let cursor: string | undefined
    const seen = new Set<string>()
    do {
      let data: unknown
      try {
        data = await query("com.atproto.space.listRecords", {
          ...params,
          collection,
          limit: 100,
          cursor,
        })
      } catch (error) {
        if (
          !cursor &&
          error instanceof DriveError &&
          ["RepoNotFound", "SpaceNotFound"].includes(error.code)
        )
          return records
        throw error
      }
      const page = parse(
        z.object({
          records: z.array(z.object({ rkey: z.string(), cid: cidSchema, value: z.unknown() })),
          cursor: z.string().optional(),
        }),
        data,
      )
      records.push(...page.records)
      if (records.length > 10_000) throw new DriveError(413, "Too many records.")
      cursor = page.cursor
      if (cursor && seen.has(cursor))
        throw new DriveError(502, "The PDS repeated a pagination cursor.")
      if (cursor) seen.add(cursor)
    } while (cursor)
    return records
  }
  const all = async (): Promise<StoredFile[]> =>
    (await listRecords(FILE)).map((data) => ({
      id: parse(idSchema, data.rkey),
      revision: data.cid,
      record: parse(recordSchema, data.value),
    }))
  const entry = ({ id, revision, record }: StoredFile): FileEntry => ({
    id,
    revision,
    uri: `${space.uri}/${did}/${FILE}/${id}`,
    name: record.name,
    parentId: record.parentId,
    kind: record.isDirectory ? "directory" : "file",
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    trashedAt: record.trashedAt,
    size: record.blob?.size ?? 0,
    blob: record.blob
      ? { cid: record.blob.ref.$link, mimeType: record.blob.mimeType, size: record.blob.size }
      : undefined,
  })
  const parent = async (id?: string, child?: string) => {
    const seen = new Set<string>()
    while (id) {
      if (seen.has(id) || id === child) throw new DriveError(400, "Folders cannot form a cycle.")
      seen.add(id)
      const file = await get(id)
      if (!file.record.isDirectory || file.record.trashedAt)
        throw new DriveError(409, "The destination folder is unavailable.")
      id = file.record.parentId
    }
  }
  const ensureSpace = async () => {
    const exists = async () => {
      let data: unknown
      try {
        data = await query("com.atproto.simplespace.getSpace", { space: space.uri })
      } catch (error) {
        if (error instanceof DriveError && error.code === "SpaceNotFound") return false
        throw error
      }
      const info = parse(
        z.object({
          uri: z.string(),
          readPolicy: z.object({ $type: z.string() }),
          writePolicy: z.object({ $type: z.string() }),
          appAccess: z.object({ $type: z.string() }),
        }),
        data,
        "space information",
      )
      if (
        info.uri !== space.uri ||
        info.readPolicy.$type !== "com.atproto.simplespace.defs#memberListPolicy" ||
        info.writePolicy.$type !== "com.atproto.simplespace.defs#memberListPolicy" ||
        info.appAccess.$type !== "com.atproto.simplespace.defs#open"
      )
        throw new DriveError(
          403,
          "Crate requires a private member-list space with open app access.",
        )
      return true
    }
    if (await exists()) return
    try {
      await procedure("com.atproto.simplespace.createSpace", {
        type: SPACE,
        skey: "self",
        readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
        writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
        appAccess: { $type: "com.atproto.simplespace.defs#open" },
      })
    } catch (error) {
      if (!(error instanceof DriveError && error.code === "SpaceAlreadyExists")) throw error
    }
    if (!(await exists())) throw new DriveError(502, "The PDS did not create the private space.")
  }
  const apply = async (writes: Write[]) => {
    const body = { ...params, writes }
    if (writes.length > 200 || new TextEncoder().encode(JSON.stringify(body)).length > 1_000_000)
      throw new DriveError(413, "This operation is too large.")
    await procedure("com.atproto.space.applyWrites", body)
  }
  const claimKey = async (record: FileRecord) =>
    Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(JSON.stringify([record.parentId ?? null, record.name])),
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("")
  const write = (operation: string, collection: string, rkey: string, value?: unknown): Write => ({
    $type: `com.atproto.space.applyWrites#${operation}`,
    collection,
    rkey,
    ...(value === undefined ? {} : { value }),
  })
  const claim = async (id: string, record: FileRecord) =>
    write("create", NAME, await claimKey(record), {
      $type: NAME,
      fileId: id,
      parentId: record.parentId,
      name: record.name,
    })
  const checked = async (id: string, revision: string) => {
    const file = await get(id)
    if (file.revision !== revision)
      throw new DriveError(409, "The file changed on another client. Refresh before saving.")
    return file
  }
  const active = (file: StoredFile) => {
    if (file.record.trashedAt) throw new DriveError(409, "Restore this file before editing it.")
  }
  const commit = async (current: StoredFile, next: FileRecord) => {
    if (next.parentId !== current.record.parentId)
      throw new DriveError(400, "Moving existing files is not supported.")
    if (JSON.stringify(next) === JSON.stringify(current.record)) return entry(current)
    if (!next.trashedAt) await parent(next.parentId, current.id)
    next = {
      ...next,
      updatedAt: new Date(
        Math.max(Date.now(), Date.parse(current.record.updatedAt) + 1),
      ).toISOString(),
    }
    // Creating the snapshot atomically makes concurrent writers of the same revision conflict.
    const writes = [
      write("create", VERSION, `${current.id}.${current.revision}`, {
        $type: VERSION,
        fileId: current.id,
        revision: current.revision,
        capturedAt: next.updatedAt,
        record: current.record,
      }),
    ]
    const renamed = current.record.name !== next.name
    if (!current.record.trashedAt && (renamed || next.trashedAt))
      writes.push(write("delete", NAME, await claimKey(current.record)))
    if (!next.trashedAt && (renamed || current.record.trashedAt))
      writes.push(await claim(current.id, next))
    writes.push(write("update", FILE, current.id, next))
    await apply(writes)
    return entry(await get(current.id))
  }
  const verify = async (blob: z.infer<typeof blobSchema>, bytes: Uint8Array<ArrayBuffer>) => {
    const cid = CID.parse(blob.ref.$link)
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    if (
      blob.size !== bytes.length ||
      cid.code !== 0x55 ||
      cid.multihash.code !== 0x12 ||
      digest.length !== cid.multihash.digest.length ||
      digest.some((b, i) => b !== cid.multihash.digest[i])
    )
      throw new DriveError(502, "File bytes do not match the PDS blob reference.")
  }
  const uploadBlob = async (file: Blob) => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const { blob } = parse(
      z.object({ blob: blobSchema }),
      await responseData(
        await fetch("/xrpc/com.atproto.repo.uploadBlob", {
          method: "POST",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: bytes,
        }),
      ),
    )
    await verify(blob, bytes)
    return blob
  }
  const create = async (name: string, kind: FileEntry["kind"], parentId?: string, file?: Blob) => {
    await parent(parentId)
    await ensureSpace()
    const now = new Date().toISOString()
    const record: FileRecord = {
      $type: FILE,
      name,
      parentId,
      isDirectory: kind === "directory",
      createdAt: now,
      updatedAt: now,
      blob: kind === "file" ? await uploadBlob(file ?? new Blob([])) : undefined,
    }
    const id = TID.nextStr()
    await apply([await claim(id, record), write("create", FILE, id, record)])
    return entry(await get(id))
  }
  return {
    space,
    get: async (id: string) => entry(await get(id)),
    create,
    list: async () => ({ files: (await all()).map(entry) }),
    rename: async (id: string, revision: string, name: string) => {
      const file = await checked(id, revision)
      active(file)
      return commit(file, { ...file.record, name })
    },
    trash: async (id: string, revision: string, restore = false) => {
      const file = await checked(id, revision)
      return commit(file, {
        ...file.record,
        trashedAt: restore ? undefined : new Date().toISOString(),
      })
    },
    replace: async (id: string, revision: string, content: File) => {
      const file = await checked(id, revision)
      active(file)
      if (file.record.isDirectory) throw new DriveError(400, "Folders cannot contain file bytes.")
      return commit(file, { ...file.record, blob: await uploadBlob(content) })
    },
    duplicate: async (id: string, revision: string, name: string, parentId?: string) => {
      const source = await checked(id, revision)
      active(source)
      await parent(source.record.parentId)
      await parent(parentId)
      const files = source.record.isDirectory ? await all() : []
      const newId = TID.nextStr(),
        mapping = new Map([[id, newId]]),
        queue = [source],
        writes: Write[] = []
      for (const file of queue) {
        if (writes.length >= 200) throw new DriveError(413, "This operation is too large.")
        const copyId = mapping.get(file.id)!,
          now = new Date().toISOString()
        const record: FileRecord = {
          ...file.record,
          name: file.id === id ? name : file.record.name,
          parentId: file.id === id ? parentId : mapping.get(file.record.parentId!),
          createdAt: now,
          updatedAt: now,
          trashedAt: undefined,
        }
        writes.push(await claim(copyId, record), write("create", FILE, copyId, record))
        for (const child of files.filter(
          (child) => child.record.parentId === file.id && !child.record.trashedAt,
        )) {
          if (mapping.has(child.id))
            throw new DriveError(400, "The source folder contains a cycle.")
          mapping.set(child.id, TID.nextStr())
          queue.push(child)
        }
      }
      await apply(writes)
      return entry(await get(newId))
    },
    restoreVersion: async (id: string, revision: string, versionId: string) => {
      const current = await checked(id, revision)
      active(current)
      const data = await getRecord(VERSION, versionId)
      const version = parse(
        z.object({
          $type: z.literal(VERSION),
          fileId: idSchema,
          revision: cidSchema,
          capturedAt: z.iso.datetime({ offset: true }),
          record: recordSchema,
        }),
        data.value,
      )
      if (version.fileId !== id || versionId !== `${id}.${version.revision}`)
        throw new DriveError(404, "Version not found.")
      if (version.record.isDirectory !== current.record.isDirectory)
        throw new DriveError(400, "The version has a different file kind.")
      return commit(current, {
        ...version.record,
        parentId: current.record.parentId,
        createdAt: current.record.createdAt,
        trashedAt: undefined,
      })
    },
    download: async (id: string) => {
      const file = await get(id)
      active(file)
      await parent(file.record.parentId)
      const blob = file.record.blob
      if (!blob) throw new DriveError(400, "Folders cannot be downloaded.")
      const response = await fetch(
        queryPath("com.atproto.space.getBlob", { ...params, cid: blob.ref.$link }),
      )
      if (!response.ok) await responseData(response)
      const bytes = new Uint8Array(await response.arrayBuffer())
      await verify(blob, bytes)
      return { bytes, name: file.record.name, mimeType: blob.mimeType }
    },
  }
}

export function byteRange(header: string, length: number): [number, number] | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || !length || (!match[1] && !match[2])) return
  const first = match[1] ? Number(match[1]) : undefined
  const last = match[2] ? Number(match[2]) : undefined
  if (
    (first !== undefined && !Number.isSafeInteger(first)) ||
    (last !== undefined && !Number.isSafeInteger(last))
  )
    return
  if (first === undefined && !last) return
  const start = first ?? Math.max(0, length - last!)
  const end = first === undefined || last === undefined ? length : Math.min(length, last + 1)
  if (start >= end || start >= length) return
  return [start, end]
}
