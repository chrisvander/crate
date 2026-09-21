import { createDrive } from "../lib/server/drive"
import { ActionError, defineAction, type ActionAPIContext } from "astro:actions"
import { z } from "astro/zod"
import { DriveError, idSchema, cidSchema, nameSchema, MAX_BYTES } from "../lib/server/drive/model"
import type { FileEntry } from "../lib/api"
import { restoreOrder } from "../lib/restore"

export async function requireDrive(context: Pick<ActionAPIContext, "locals" | "request">) {
  const { client, did } = await context.locals.getATProtoClient()
  if (!did) throw new DriveError(401, "Sign in to manage files.")
  return createDrive(
    (path, init) => client.agent.fetchHandler(path, { ...init, signal: context.request.signal }),
    did,
  )
}
const fileEntrySchema: z.ZodType<FileEntry> = z.object({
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
async function run<T>(output: z.ZodType<T>, operation: () => Promise<T>): Promise<T> {
  try {
    const result = output.safeParse(await operation())
    if (!result.success) throw new DriveError(502, "The drive returned malformed output.")
    return result.data
  } catch (error) {
    if (error instanceof DriveError)
      throw new ActionError({
        code: ActionError.statusToCode(error.status),
        message: error.message,
      })
    throw error
  }
}
const revisionInput = z.object({ id: idSchema, revision: cidSchema })
const destination = { name: nameSchema, parentId: idSchema.optional() }
const fileInput = z
  .instanceof(File)
  .refine((file) => file.size <= MAX_BYTES, "The file is too large")
const uploadInput = fileInput.refine(
  (file) => nameSchema.safeParse(file.name).success,
  "Invalid filename",
)
export const server = {
  files: {
    list: defineAction({
      handler: (_, ctx) =>
        run(z.object({ files: z.array(fileEntrySchema) }), async () =>
          (await requireDrive(ctx)).list(),
        ),
    }),
    create: defineAction({
      input: z.object({ ...destination, kind: z.enum(["file", "directory"]) }),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).create(input.name, input.kind, input.parentId),
        ),
    }),
    rename: defineAction({
      input: revisionInput.extend({ name: nameSchema }),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).rename(input.id, input.revision, input.name),
        ),
    }),
    duplicate: defineAction({
      input: revisionInput.extend(destination),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).duplicate(input.id, input.revision, input.name, input.parentId),
        ),
    }),
    trash: defineAction({
      input: revisionInput,
      handler: (input, ctx) =>
        run(fileEntrySchema, async () => (await requireDrive(ctx)).trash(input.id, input.revision)),
    }),
    restore: defineAction({
      input: revisionInput,
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).trash(input.id, input.revision, true),
        ),
    }),
    restoreMany: defineAction({
      input: z.array(revisionInput).max(100),
      handler: (input, ctx) =>
        run(z.void(), async () => {
          const drive = await requireDrive(ctx)
          const files = await Promise.all(
            input.map(async (item) => {
              const file = await drive.get(item.id)
              if (file.revision !== item.revision)
                throw new DriveError(
                  409,
                  "The file changed on another client. Refresh before saving.",
                )
              return file
            }),
          )
          const ordered = await restoreOrder(files, async (id) => {
            try {
              return await drive.get(id)
            } catch (error) {
              if (error instanceof DriveError && error.status === 404) return
              throw error
            }
          })
          for (const file of ordered) await drive.trash(file.id, file.revision, true)
        }),
    }),
    upload: defineAction({
      accept: "form",
      input: z.object({ file: uploadInput, parentId: idSchema.optional() }),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).create(input.file.name, "file", input.parentId, input.file),
        ),
    }),
    replace: defineAction({
      accept: "form",
      input: revisionInput.extend({ file: fileInput }),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).replace(input.id, input.revision, input.file),
        ),
    }),
    restoreVersion: defineAction({
      input: revisionInput.extend({ versionId: z.string().max(512) }),
      handler: (input, ctx) =>
        run(fileEntrySchema, async () =>
          (await requireDrive(ctx)).restoreVersion(input.id, input.revision, input.versionId),
        ),
    }),
  },
}
