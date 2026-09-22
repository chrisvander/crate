import { z } from "astro/zod"
import { isValidTid } from "@atproto/syntax"
import { network } from "@crate/lexicons"
import { isTypedBlobRef, parseCidSafe, type TypedBlobRef } from "@atproto/lex-data"

export const FILE = network.crate.file.$nsid
export const VERSION = network.crate.fileVersion.$nsid
export const NAME = network.crate.fileName.$nsid
export const SPACE = "network.crate.drive"
export const MAX_BYTES = 1_073_741_824
export const idSchema = z.string().refine(isValidTid, "Invalid file ID")
export const cidSchema = z.string().refine((value) => parseCidSafe(value) !== null, "Invalid CID")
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
export type FileRecord = Omit<network.crate.file.Main, "blob"> & { blob?: TypedBlobRef }
export type VersionRecord = Omit<network.crate.fileVersion.Main, "record"> & { record: FileRecord }

function validFileRules(record: network.crate.file.Main): record is FileRecord {
  return (
    nameSchema.safeParse(record.name).success &&
    (record.isDirectory ? !record.blob : isTypedBlobRef(record.blob))
  )
}

export const recordSchema = z.custom<FileRecord>(
  (value) => network.crate.file.main.matches(value) && validFileRules(value),
  "Invalid file record or file/directory blob combination",
)
export const versionSchema = z.custom<VersionRecord>(
  (value) => network.crate.fileVersion.main.matches(value) && validFileRules(value.record),
  "Invalid version record",
)
export const blobSchema = z.custom<TypedBlobRef>(
  (value) => isTypedBlobRef(value) && value.size <= MAX_BYTES,
  "Invalid blob reference",
)
export type StoredFile = { id: string; revision: string; record: FileRecord }
export type Write = {
  $type: string
  collection: string
  rkey: string
  value?: FileRecord | VersionRecord | network.crate.fileName.Main
}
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
export function parse<T>(schema: z.ZodType<T>, value: unknown, context = "record"): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`)
      .join("; ")
    throw new DriveError(502, `The PDS returned malformed ${context} (${details}).`)
  }
  return result.data
}
