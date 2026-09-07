# Crate Web

Astro renders pages and exposes validated server actions; the interactive file explorer is built on Preact. `at-astro` owns OAuth, and the actions use its authenticated client to access the private ATProto Space directly. Run from the repository root:

- `just dev-web` serves Astro at `http://127.0.0.1:5173`.
- `just dev` starts the full web/server stack.
- `just build-web` writes the Cloudflare Worker and static assets to `dist/packages/web`.

## Contracts and state

Action inputs are validated on the server. Existing UI data types still come from
the generated `@crate/client` package; it is imported only for types.
Files have stable record IDs; revision CIDs are concurrency tokens, not cache keys.
TanStack DB owns one files collection per account-scoped `DbClient`. The explorer
uses `useLiveQuery` for directory filtering, sorting, subscriptions, loading status,
and pending rows. Folder navigation queries existing records without another fetch.

The collection declaration uses TanStack DB’s Query adapter to load Astro actions.
TanStack Query handles fetching, retries, and refetching after successful writes.
DB starts sync when queried, reuses collections, and cleans up inactive collections.
Uploads and duplication use `createOptimisticAction`; the UI observes native
transaction promises for errors. DB owns optimistic state and rollback; the adapter
reconciles it with refetched PDS records. Refresh uses the adapter’s native refetch.
Each account scope has its own QueryClient, so cached files cannot cross accounts.

Closing the account's client scope cleans up its collections. Already dispatched
Astro actions can still complete. There is no offline persistence or live PDS
subscription. Preferences, selection, and breadcrumb state remain local.
