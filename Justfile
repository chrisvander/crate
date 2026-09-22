set dotenv-load := true
set positional-arguments := true

export PATH := justfile_directory() + "/node_modules/.bin:" + env("PATH")

# List available commands.
default:
    @just --list

# Install JavaScript dependencies from the lockfile.
install:
    bun install --frozen-lockfile

# Start the Astro web app.
dev: dev-web

dev-web:
    bun run --filter @crate/web dev

build: build-web

build-web:
    bun run --filter @crate/web build

# Generate TypeScript validators/models and Swift models from the Lexicon JSON.
generate:
    bun scripts/models/index.ts

publish: publish-lexicons

validate-lexicons:
    bun scripts/models/index.ts --validate

# Publish authored schemas with the signed-in Goat account (use create for first publication).
publish-lexicons operation="update": validate-lexicons
    #!/usr/bin/env bash
    set -euo pipefail
    case "$1" in create|update) ;; *) echo 'Expected create or update' >&2; exit 1 ;; esac
    command -v goat >/dev/null
    command -v jq >/dev/null
    record=$(mktemp)
    trap 'rm -f "$record"' EXIT
    for schema in lexicons/network/crate/*.json; do
        id=$(jq -er '.id' "$schema")
        jq '. + {"$type": "com.atproto.lexicon.schema"}' "$schema" > "$record"
        goat record "$1" --no-validate --rkey "$id" "$record"
    done

# Verify both generated model packages match the Lexicon JSON.
check-contracts:
    bun scripts/models/index.ts --check

test:
    vitest run
    just test-swift

test-swift *args:
    swift test --package-path packages/swift-models --build-system native --disable-sandbox --disable-experimental-prebuilts --enable-xctest "$@"

test-browser *args:
    playwright test "$@"

typecheck:
    bun node_modules/typescript/bin/tsc -b tsconfig.json
    bun run --filter @crate/web check:astro

format:
    oxfmt .
    bun run --filter @crate/web format:astro

format-check:
    oxfmt --check .
    bun run --filter @crate/web format:astro:check

lint:
    oxlint . --deny-warnings

# Run the complete validation suite.
check: format-check lint typecheck test check-contracts

infra-preview:
    pulumi preview --cwd infra --stack prod

infra-up:
    pulumi up --cwd infra --stack prod
