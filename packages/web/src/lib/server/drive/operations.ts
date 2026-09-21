import { z } from "astro/zod"
import { TID } from "@atproto/common-web"
import type { FileEntry } from "../../api"
import {
  FILE,
  VERSION,
  idSchema,
  cidSchema,
  recordSchema,
  parse,
  DriveError,
  type FileRecord,
  type Write,
} from "./model"
import { ensureSpace, apply, getRecord, type DriveContext } from "./pds"
import {
  getFile,
  listFiles,
  fileEntry,
  requireParent,
  getRevision,
  requireActive,
  commitFile,
  claimFilename,
  recordWrite,
} from "./files"
import { uploadBlob } from "./content"

export async function create(
  context: DriveContext,
  name: string,
  kind: FileEntry["kind"],
  parentId?: string,
  file?: Blob,
) {
  await requireParent(context, parentId)
  await ensureSpace(context)
  const now = new Date().toISOString()
  const record: FileRecord = {
    $type: FILE,
    name,
    parentId,
    isDirectory: kind === "directory",
    createdAt: now,
    updatedAt: now,
    blob: kind === "file" ? await uploadBlob(context, file ?? new Blob([])) : undefined,
  }
  const id = TID.nextStr()
  await apply(context, [await claimFilename(id, record), recordWrite("create", FILE, id, record)])
  return fileEntry(context, await getFile(context, id))
}

export async function rename(context: DriveContext, id: string, revision: string, name: string) {
  const file = await getRevision(context, id, revision)
  requireActive(file)
  return commitFile(context, file, { ...file.record, name })
}

export async function trash(context: DriveContext, id: string, revision: string, restore = false) {
  const file = await getRevision(context, id, revision)
  return commitFile(context, file, {
    ...file.record,
    trashedAt: restore ? undefined : new Date().toISOString(),
  })
}

export async function replace(context: DriveContext, id: string, revision: string, content: File) {
  const file = await getRevision(context, id, revision)
  requireActive(file)
  if (file.record.isDirectory) throw new DriveError(400, "Folders cannot contain file bytes.")
  return commitFile(context, file, { ...file.record, blob: await uploadBlob(context, content) })
}

export async function duplicate(
  context: DriveContext,
  id: string,
  revision: string,
  name: string,
  parentId?: string,
) {
  const source = await getRevision(context, id, revision)
  requireActive(source)
  await requireParent(context, source.record.parentId)
  await requireParent(context, parentId)
  const files = source.record.isDirectory ? await listFiles(context) : []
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
    writes.push(await claimFilename(copyId, record), recordWrite("create", FILE, copyId, record))
    for (const child of files.filter(
      (child) => child.record.parentId === file.id && !child.record.trashedAt,
    )) {
      if (mapping.has(child.id)) throw new DriveError(400, "The source folder contains a cycle.")
      mapping.set(child.id, TID.nextStr())
      queue.push(child)
    }
  }
  await apply(context, writes)
  return fileEntry(context, await getFile(context, newId))
}

export async function restoreVersion(
  context: DriveContext,
  id: string,
  revision: string,
  versionId: string,
) {
  const current = await getRevision(context, id, revision)
  requireActive(current)
  const data = await getRecord(context, VERSION, versionId)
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
  return commitFile(context, current, {
    ...version.record,
    parentId: current.record.parentId,
    createdAt: current.record.createdAt,
    trashedAt: undefined,
  })
}
