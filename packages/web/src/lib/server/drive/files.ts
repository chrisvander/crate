import { toDatetimeString } from "@atproto/syntax"
import type { FileEntry } from "../../api"
import {
  FILE,
  VERSION,
  NAME,
  idSchema,
  recordSchema,
  parse,
  DriveError,
  type FileRecord,
  type StoredFile,
  type Write,
} from "./model"
import { getRecord, listRecords, apply, type DriveContext } from "./pds"

export async function getFile(context: DriveContext, id: string): Promise<StoredFile> {
  const data = await getRecord(context, FILE, id)
  return { id, revision: data.cid, record: parse(recordSchema, data.value) }
}

export async function listFiles(context: DriveContext): Promise<StoredFile[]> {
  return (await listRecords(context, FILE)).map((data) => ({
    id: parse(idSchema, data.rkey),
    revision: data.cid,
    record: parse(recordSchema, data.value),
  }))
}

export function fileEntry(context: DriveContext, { id, revision, record }: StoredFile): FileEntry {
  return {
    id,
    revision,
    uri: `${context.space.uri}/${context.did}/${FILE}/${id}`,
    name: record.name,
    parentId: record.parentId,
    kind: record.isDirectory ? "directory" : "file",
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    trashedAt: record.trashedAt,
    size: record.blob?.size ?? 0,
    blob: record.blob
      ? { cid: record.blob.ref.toString(), mimeType: record.blob.mimeType, size: record.blob.size }
      : undefined,
  }
}

export async function requireParent(context: DriveContext, id?: string, child?: string) {
  const seen = new Set<string>()
  while (id) {
    if (seen.has(id) || id === child) throw new DriveError(400, "Folders cannot form a cycle.")
    seen.add(id)
    const file = await getFile(context, id)
    if (!file.record.isDirectory || file.record.trashedAt)
      throw new DriveError(409, "The destination folder is unavailable.")
    id = file.record.parentId
  }
}

export async function filenameClaimKey(record: FileRecord) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([record.parentId ?? null, record.name])),
      ),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("")
}

export function recordWrite(
  operation: string,
  collection: string,
  rkey: string,
  value?: Write["value"],
): Write {
  return {
    $type: `com.atproto.space.applyWrites#${operation}`,
    collection,
    rkey,
    ...(value === undefined ? {} : { value }),
  }
}

export async function claimFilename(id: string, record: FileRecord) {
  return recordWrite("create", NAME, await filenameClaimKey(record), {
    $type: NAME,
    fileId: id,
    parentId: record.parentId,
    name: record.name,
  })
}

export async function getRevision(context: DriveContext, id: string, revision: string) {
  const file = await getFile(context, id)
  if (file.revision !== revision)
    throw new DriveError(409, "The file changed on another client. Refresh before saving.")
  return file
}

export function requireActive(file: StoredFile) {
  if (file.record.trashedAt) throw new DriveError(409, "Restore this file before editing it.")
}

export async function commitFile(context: DriveContext, current: StoredFile, next: FileRecord) {
  if (next.parentId !== current.record.parentId)
    throw new DriveError(400, "Moving existing files is not supported.")
  if (JSON.stringify(next) === JSON.stringify(current.record)) return fileEntry(context, current)
  if (!next.trashedAt) await requireParent(context, next.parentId, current.id)
  next = {
    ...next,
    updatedAt: toDatetimeString(
      new Date(Math.max(Date.now(), Date.parse(current.record.updatedAt) + 1)),
    ),
  }
  // Creating the snapshot atomically makes concurrent writers of the same revision conflict.
  const writes = [
    recordWrite("create", VERSION, `${current.id}.${current.revision}`, {
      $type: VERSION,
      fileId: current.id,
      revision: current.revision,
      capturedAt: next.updatedAt,
      record: current.record,
    }),
  ]
  const renamed = current.record.name !== next.name
  if (!current.record.trashedAt && (renamed || next.trashedAt))
    writes.push(recordWrite("delete", NAME, await filenameClaimKey(current.record)))
  if (!next.trashedAt && (renamed || current.record.trashedAt))
    writes.push(await claimFilename(current.id, next))
  writes.push(recordWrite("update", FILE, current.id, next))
  await apply(context, writes)
  return fileEntry(context, await getFile(context, current.id))
}
