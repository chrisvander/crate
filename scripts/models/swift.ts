import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"

// The pinned swift-atproto generator omits record discriminators in Codable.
// Keep this workaround checked so an upstream change cannot silently bypass it.
export async function fixSwiftRecordTypes(path: string, recordCount: number) {
  const source = await readFile(path, "utf8")
  const encoder = "var container = encoder.container(keyedBy: CodingKeys.self)"
  const decoder = "let keyedContainer = try decoder.container(keyedBy: CodingKeys.self)"
  assert.equal(source.split(encoder).length - 1, recordCount)
  assert.equal(source.split(decoder).length - 1, recordCount)
  const fixed = source
    .replaceAll(encoder, `${encoder}\n      try container.encode(Self.nsId, forKey: .type)`)
    .replaceAll(
      decoder,
      `${decoder}\n      guard try keyedContainer.decode(Swift.String.self, forKey: .type) == Self.nsId else {\n        throw DecodingError.dataCorruptedError(forKey: .type, in: keyedContainer, debugDescription: "Unexpected record type")\n      }`,
    )
  await writeFile(path, fixed)
}
