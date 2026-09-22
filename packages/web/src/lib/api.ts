import { z } from "astro/zod"
import { idSchema, cidSchema, nameSchema, MAX_BYTES } from "./server/drive/model"

export const fileEntrySchema = z.object({
  id: idSchema,
  revision: cidSchema,
  uri: z.string().min(1),
  name: nameSchema,
  parentId: idSchema.optional(),
  kind: z.enum(["file", "directory"]),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  trashedAt: z.iso.datetime({ offset: true }).optional(),
  size: z.number().int().min(0).max(MAX_BYTES),
  blob: z
    .object({
      cid: cidSchema,
      mimeType: z.string().min(1),
      size: z.number().int().min(0).max(MAX_BYTES),
    })
    .optional(),
})

export type FileEntry = z.infer<typeof fileEntrySchema>
