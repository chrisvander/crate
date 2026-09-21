import { z } from "astro/zod"
import { isValidTid } from "@atproto/syntax"
import { CID } from "multiformats/cid"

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
export const blobSchema = z.object({
  $type: z.literal("blob"),
  ref: z.object({ $link: cidSchema }),
  mimeType: z.string().min(1),
  size: z.number().int().min(0).max(MAX_BYTES),
})
export const recordSchema = z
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
export type FileRecord = z.infer<typeof recordSchema>
export type StoredFile = { id: string; revision: string; record: FileRecord }
export type Write = { $type: string; collection: string; rkey: string; value?: unknown }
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
