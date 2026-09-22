import { lexParse, lexStringify } from "@atproto/lex-json"
import type { LexValue, LexMap } from "@atproto/lex-data"
import { z } from "astro/zod"
import { SPACE, cidSchema, parse, DriveError, type PdsFetch, type Write } from "./model"

export function personalSpace(did: string) {
  return { uri: `at://${did}/space/${SPACE}/self`, authorityDid: did, type: SPACE, key: "self" }
}

export function driveContext(fetch: PdsFetch, did: string) {
  const space = personalSpace(did)
  return { fetch, did, space, params: { space: space.uri, repo: did } }
}

export type DriveContext = ReturnType<typeof driveContext>

export async function responseData(response: Response): Promise<LexValue> {
  if (response.ok) {
    try {
      return lexParse(await response.text(), { strict: true })
    } catch {
      throw new DriveError(502, "The PDS returned malformed JSON or AT Protocol data.")
    }
  }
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

export function queryPath(method: string, params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) query.set(key, String(value))
  return `/xrpc/${method}?${query}` as const
}
const query = async (
  context: DriveContext,
  method: string,
  params: Record<string, string | number | undefined>,
) => responseData(await context.fetch(queryPath(method, params)))

const procedure = async (context: DriveContext, method: string, body: LexMap) =>
  responseData(
    await context.fetch(`/xrpc/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: lexStringify(body),
    }),
  )

export async function getRecord(context: DriveContext, collection: string, rkey: string) {
  return parse(
    z.object({ cid: cidSchema, value: z.unknown() }),
    await query(context, "com.atproto.space.getRecord", { ...context.params, collection, rkey }),
  )
}

async function listPage(context: DriveContext, collection: string, cursor?: string) {
  try {
    return parse(
      z.object({
        records: z.array(z.object({ rkey: z.string(), cid: cidSchema, value: z.unknown() })),
        cursor: z.string().optional(),
      }),
      await query(context, "com.atproto.space.listRecords", {
        ...context.params,
        collection,
        limit: 100,
        cursor,
      }),
    )
  } catch (error) {
    if (
      !cursor &&
      error instanceof DriveError &&
      ["RepoNotFound", "SpaceNotFound"].includes(error.code)
    )
      return
    throw error
  }
}

export async function listRecords(context: DriveContext, collection: string) {
  const records: { rkey: string; cid: string; value: unknown }[] = []
  let cursor: string | undefined
  const seen = new Set<string>()
  do {
    const page = await listPage(context, collection, cursor)
    if (!page) return records
    records.push(...page.records)
    if (records.length > 10_000) throw new DriveError(413, "Too many records.")
    cursor = page.cursor
    if (cursor && seen.has(cursor))
      throw new DriveError(502, "The PDS repeated a pagination cursor.")
    if (cursor) seen.add(cursor)
  } while (cursor)
  return records
}

async function getSpace(context: DriveContext) {
  try {
    return parse(
      z.object({
        uri: z.string(),
        readPolicy: z.object({ $type: z.string() }),
        writePolicy: z.object({ $type: z.string() }),
        appAccess: z.object({ $type: z.string() }),
      }),
      await query(context, "com.atproto.simplespace.getSpace", { space: context.space.uri }),
      "space information",
    )
  } catch (error) {
    if (error instanceof DriveError && error.code === "SpaceNotFound") return
    throw error
  }
}

async function spaceExists(context: DriveContext) {
  const info = await getSpace(context)
  if (!info) return false
  if (
    info.uri !== context.space.uri ||
    info.readPolicy.$type !== "com.atproto.simplespace.defs#memberListPolicy" ||
    info.writePolicy.$type !== "com.atproto.simplespace.defs#memberListPolicy" ||
    info.appAccess.$type !== "com.atproto.simplespace.defs#open"
  )
    throw new DriveError(403, "Crate requires a private member-list space with open app access.")
  return true
}

export async function ensureSpace(context: DriveContext) {
  if (await spaceExists(context)) return
  try {
    await procedure(context, "com.atproto.simplespace.createSpace", {
      type: SPACE,
      skey: "self",
      readPolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
      writePolicy: { $type: "com.atproto.simplespace.defs#memberListPolicy" },
      appAccess: { $type: "com.atproto.simplespace.defs#open" },
    })
  } catch (error) {
    if (!(error instanceof DriveError && error.code === "SpaceAlreadyExists")) throw error
  }
  if (!(await spaceExists(context)))
    throw new DriveError(502, "The PDS did not create the private space.")
}

export async function apply(context: DriveContext, writes: Write[]) {
  const body = { ...context.params, writes }
  if (writes.length > 200 || new TextEncoder().encode(lexStringify(body)).length > 1_000_000)
    throw new DriveError(413, "This operation is too large.")
  await procedure(context, "com.atproto.space.applyWrites", body)
}
