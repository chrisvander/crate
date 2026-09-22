import { describe, expect, it } from "vitest"
import { lexParse, lexStringify } from "@atproto/lex"
import { network } from "@crate/lexicons"
import directory from "../../../../../swift-models/Tests/CrateModelsTests/Fixtures/directory.json"
import file from "../../../../../swift-models/Tests/CrateModelsTests/Fixtures/file.json"
import version from "../../../../../swift-models/Tests/CrateModelsTests/Fixtures/version.json"
import name from "../../../../../swift-models/Tests/CrateModelsTests/Fixtures/name.json"
import { recordSchema, versionSchema } from "./model"
import { filenameClaimKey } from "./files"

const records = network.crate
const blobFile = lexParse(JSON.stringify(file))

describe("generated Lexicon records", () => {
  it.each([
    [directory, records.file.main],
    [file, records.file.main],
    [version, records.fileVersion.main],
    [name, records.fileName.main],
  ])("preserves the shared Swift JSON fixture %#", (fixture, schema) => {
    const value = lexParse(JSON.stringify(fixture))
    expect(schema.matches(value)).toBe(true)
    expect(JSON.parse(lexStringify(value))).toEqual(fixture)
  })

  it.each([
    { updatedAt: "yesterday" },
    { parentId: "invalid-tid" },
    { $type: "network.crate.other" },
    { name: "" },
    { name: "é".repeat(513) },
    { createdAt: undefined },
  ])("rejects invalid file fields %j", (change) => {
    expect(records.file.main.matches({ ...directory, ...change })).toBe(false)
  })

  it("applies blob limits from the Lexicon", () => {
    const oversized = lexParse(
      JSON.stringify({ ...file, blob: { ...file.blob, size: 1073741825 } }),
    )
    expect(records.file.main.matches(oversized)).toBe(false)
  })

  it.each([
    { fileId: "invalid-tid" },
    { revision: "invalid-cid" },
    { capturedAt: "yesterday" },
    { record: { ...directory, parentId: "invalid-tid" } },
  ])("validates version fields and nested records %j", (change) => {
    expect(
      records.fileVersion.main.matches(lexParse(JSON.stringify({ ...version, ...change }))),
    ).toBe(false)
  })
})

describe("Crate rules beyond the Lexicons", () => {
  it("requires blobs only on files", () => {
    expect(recordSchema.safeParse(directory).success).toBe(true)
    expect(recordSchema.safeParse(blobFile).success).toBe(true)
    expect(recordSchema.safeParse({ ...directory, isDirectory: false }).success).toBe(false)
    expect(
      recordSchema.safeParse(lexParse(JSON.stringify({ ...file, isDirectory: true }))).success,
    ).toBe(false)
  })

  it.each([" ", ".", "..", "a/b", "a\\b", "bad\nname", "a".repeat(256)])(
    "rejects filename %j",
    (invalid) => {
      expect(recordSchema.safeParse({ ...directory, name: invalid }).success).toBe(false)
      const snapshot = lexParse(
        JSON.stringify({ ...version, record: { ...directory, name: invalid } }),
      )
      expect(versionSchema.safeParse(snapshot).success).toBe(false)
    },
  )

  it("preserves interoperable filename claim keys", async () => {
    const record = recordSchema.parse(directory)
    expect(await filenameClaimKey(record)).toBe(
      "cc78b9e5ea9ff8bd300f79190f7f7754b7befd1b77d87460dcf77288c4f7e27f",
    )
    expect(await filenameClaimKey({ ...record, parentId: "3mabcdef12345", name: "café.txt" })).toBe(
      "7d91c5e0f4fdb569e9fad9dc48bb18b7ca66fa09824eed7eddeb17e4a53d2961",
    )
  })
})
