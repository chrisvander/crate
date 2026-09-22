import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const temporary = await mkdtemp(join(tmpdir(), "crate-lexicons-"))

async function documents(directory: string) {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(directory.length + 1))
    .sort()
}

try {
  execFileSync(
    "cargo",
    [
      "run",
      "--locked",
      "--quiet",
      "-p",
      "crate-protocol",
      "--bin",
      "export-lexicons",
      "--",
      temporary,
    ],
    { cwd: root, stdio: "inherit" },
  )
  const checkedIn = join(root, "lexicons")
  const generated = await documents(temporary)
  const existing = await documents(checkedIn)
  if (JSON.stringify(generated) !== JSON.stringify(existing))
    throw new Error("Lexicon file list differs from the generator output.")
  for (const file of generated) {
    const [actual, expected] = await Promise.all([
      readFile(join(checkedIn, file)),
      readFile(join(temporary, file)),
    ])
    if (!actual.equals(expected))
      throw new Error(`Stale Lexicon: ${file}. Run just generate-lexicons.`)
  }
  console.log("All generated Lexicons match.")
} finally {
  await rm(temporary, { recursive: true, force: true })
}
