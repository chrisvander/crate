import { z } from "astro/zod"
import { CID } from "multiformats/cid"
import { blobSchema, parse, DriveError } from "./model"
import { responseData, queryPath, type DriveContext } from "./pds"
import { getFile, requireActive, requireParent } from "./files"

export async function verify(blob: z.infer<typeof blobSchema>, bytes: Uint8Array<ArrayBuffer>) {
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

export async function uploadBlob(context: DriveContext, file: Blob) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const { blob } = parse(
    z.object({ blob: blobSchema }),
    await responseData(
      await context.fetch("/xrpc/com.atproto.repo.uploadBlob", {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: bytes,
      }),
    ),
  )
  await verify(blob, bytes)
  return blob
}

export async function download(context: DriveContext, id: string) {
  const file = await getFile(context, id)
  requireActive(file)
  await requireParent(context, file.record.parentId)
  const blob = file.record.blob
  if (!blob) throw new DriveError(400, "Folders cannot be downloaded.")
  const response = await context.fetch(
    queryPath("com.atproto.space.getBlob", { ...context.params, cid: blob.ref.$link }),
  )
  if (!response.ok) await responseData(response)
  const bytes = new Uint8Array(await response.arrayBuffer())
  await verify(blob, bytes)
  return { bytes, name: file.record.name, mimeType: blob.mimeType }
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
