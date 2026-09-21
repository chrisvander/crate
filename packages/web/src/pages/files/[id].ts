import type { APIRoute } from "astro"
import { create as contentDisposition } from "content-disposition"
import { requireDrive } from "../../actions"
import { DriveError, idSchema } from "../../lib/server/drive/model"
import { byteRange } from "../../lib/server/drive/content"

export const GET: APIRoute = async (context) => {
  const id = idSchema.safeParse(context.params.id)
  if (!id.success) return new Response("Invalid file ID", { status: 400 })
  try {
    const { bytes, name, mimeType } = await (await requireDrive(context)).download(id.data)
    const rangeHeader = context.request.headers.get("Range")
    const range = rangeHeader ? byteRange(rangeHeader, bytes.length) : undefined
    if (rangeHeader && !range)
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${bytes.length}`,
          "Cache-Control": "private, no-store",
        },
      })
    const body = range ? bytes.slice(...range) : bytes
    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        "Accept-Ranges": "bytes",
        ...(range ? { "Content-Range": `bytes ${range[0]}-${range[1] - 1}/${bytes.length}` } : {}),
        "Content-Type": mimeType,
        "Content-Length": String(body.length),
        "Content-Disposition": contentDisposition(name, {
          type: context.url.searchParams.has("download") ? "attachment" : "inline",
          fallback: "download",
        }),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    if (error instanceof DriveError) return new Response(error.message, { status: error.status })
    throw error
  }
}
