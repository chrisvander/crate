import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import drive from "../../lexicons/network/crate/drive.json"
import { fixSwiftRecordTypes } from "./swift"

const root = fileURLToPath(new URL("../../", import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), "crate-models-"))
const check = process.argv.includes("--check")

async function stageRecords() {
  // The alpha Space declaration is not supported by either record generator.
  assert.equal(drive.lexicon, 1)
  assert.equal(drive.id, "network.crate.drive")
  assert.equal(drive.defs.main.type, "space")
  assert.equal(drive.defs.main.key, "literal:self")
  assert.ok(drive.defs.main.name.trim())
  const records = drive.defs.main.collections
  assert.equal(new Set(records).size, records.length)
  const expected = [
    "network/crate/drive.json",
    ...records.map((id) => `${id.replaceAll(".", "/")}.json`),
  ].sort()
  assert.deepEqual(await files(join(root, "lexicons")), expected)
  await mkdir(join(temporary, "records"))
  for (const id of records) {
    const source = join(root, "lexicons", `${id.replaceAll(".", "/")}.json`)
    await cp(source, join(temporary, "records", `${id}.json`))
  }
  return records
}

async function generateSwift(records: string[]) {
  const configuration = join(temporary, "swift.json")
  const output = join(temporary, "swift")
  await mkdir(output)
  await writeFile(
    configuration,
    JSON.stringify({
      dependencies: [
        {
          location: pathToFileURL(root).href,
          lexicons: [{ path: "lexicons", nsIds: records }],
          state: { revision: "local" },
        },
      ],
      generate: "client",
      accessModifier: "public",
    }),
  )
  execFileSync(
    "swift",
    [
      "run",
      "--package-path",
      join(root, "packages/swift-models"),
      "--build-system",
      "native",
      "--disable-sandbox",
      "--disable-experimental-prebuilts",
      "swift-atproto",
      "--atproto-configuration",
      configuration,
      "--outdir",
      output,
    ],
    { cwd: root, stdio: "inherit" },
  )
  await fixSwiftRecordTypes(join(output, "XRPCAPIClient.swift"), records.length)
  return output
}

async function files(directory: string) {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort()
}

async function update(output: string, destination: string) {
  const existing = join(root, destination)
  if (!check) {
    await rm(existing, { recursive: true, force: true })
    await cp(output, existing, { recursive: true })
    return
  }
  assert.deepEqual(
    await files(existing),
    await files(output),
    `Stale ${destination}; run just generate`,
  )
  for (const file of await files(output)) {
    const [actual, expected] = await Promise.all([
      readFile(join(existing, file)),
      readFile(join(output, file)),
    ])
    assert.ok(actual.equals(expected), `Stale ${destination}/${file}; run just generate`)
  }
}

try {
  const records = await stageRecords()
  const typescript = join(temporary, "typescript")
  execFileSync(
    join(root, "node_modules/.bin/lex"),
    [
      "build",
      "--lexicons",
      join(temporary, "records"),
      "--out",
      typescript,
      "--lib",
      "@atproto/lex-schema",
      "--index-file",
    ],
    { cwd: root, stdio: "inherit" },
  )
  if (!process.argv.includes("--validate")) {
    const swift = await generateSwift(records)
    await update(typescript, "packages/protocol/src/generated")
    await update(swift, "packages/swift-models/Sources/CrateModels/Generated")
  }
  console.log(check ? "Generated models match the Lexicons." : "Lexicon models validated.")
} finally {
  await rm(temporary, { recursive: true, force: true })
}
