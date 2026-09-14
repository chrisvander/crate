import { beforeEach, expect, it, vi } from "vitest"
import type { z } from "astro/zod"
import { server } from "./index"

const { create, download } = vi.hoisted(() => ({ create: vi.fn(), download: vi.fn() }))
vi.mock("astro:actions", () => ({
  defineAction: (definition: unknown) => definition,
  ActionError: class extends Error {
    static statusToCode(status: number) {
      return status
    }
    constructor({ message }: { message: string }) {
      super(message)
    }
  },
}))
vi.mock("../lib/server/drive", async (original) => ({
  ...(await original<object>()),
  createDrive: () => ({ create, download }),
}))
const actions = server.files as unknown as Record<
  string,
  {
    input: z.ZodType
    handler: (input: unknown, context: unknown) => Promise<unknown>
  }
>
const context = {
  locals: { getATProtoClient: async () => ({ did: "did:plc:test", client: {} }) },
  request: new Request("https://crate.test/files"),
}
beforeEach(() => vi.resetAllMocks())

it("rejects invalid upload filenames at the action input boundary", () => {
  expect(
    actions.upload!.input.safeParse({
      file: new File(["hello"], "../invalid.txt"),
    }).success,
  ).toBe(false)
  expect(
    actions.upload!.input.safeParse({
      file: new File(["hello"], "résumé.txt"),
    }).success,
  ).toBe(true)
})

it("rejects malformed drive results at the action output boundary", async () => {
  create.mockResolvedValue({ id: "invalid" })
  await expect(
    actions.create!.handler({ name: "Folder", kind: "directory" }, context),
  ).rejects.toThrow("The drive returned malformed output.")
})

it.each([false, true])(
  "preserves Unicode download filenames and disposition (attachment=%s)",
  async (attachment) => {
    const { GET } = await import("../pages/files/[id]")
    const { parse } = await import("content-disposition")
    const name = 'résumé "draft" (1).txt'
    download.mockResolvedValue({ bytes: new Uint8Array([1, 2]), name, mimeType: "text/plain" })
    const response = await GET({
      ...context,
      params: { id: "3k2yihzqp5b22" },
      url: new URL(`https://crate.test/files/3k2yihzqp5b22${attachment ? "?download" : ""}`),
    } as unknown as Parameters<typeof GET>[0])
    expect(response.status).toBe(200)
    expect(parse(response.headers.get("Content-Disposition")!)).toMatchObject({
      type: attachment ? "attachment" : "inline",
      parameters: { filename: name },
    })
  },
)
