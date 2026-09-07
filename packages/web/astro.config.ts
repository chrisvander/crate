import { defineConfig } from "astro/config"
import preact from "@astrojs/preact"
import cloudflare from "@astrojs/cloudflare"
import tailwindcss from "@tailwindcss/vite"
import atproto from "at-astro"

export default defineConfig({
  site: "https://crate.network",
  integrations: [
    preact({ compat: true }),
    atproto({
      name: "Crate",
      scopes: [
        "blob:*/*",
        // at-astro has not yet added Spaces alpha scopes to its public type.
        // @ts-expect-error Validated by the PDS OAuth authorization endpoint.
        "space:network.crate.drive?skey=self&collection=network.crate.file&collection=network.crate.fileVersion&collection=network.crate.fileName&action=read_self&action=create&action=update&action=delete&manage=create",
      ],
      redirectAfterSignIn: "/files",
      redirectAfterSignOut: "/login",
    }),
  ],
  output: "server",
  adapter: cloudflare(),
  security: { actionBodySizeLimit: 1024 ** 3 },
  outDir: "../../dist/packages/web",
  server: { host: "127.0.0.1", port: 5173 },
  vite: {
    plugins: [tailwindcss()],
    environments: { ssr: { optimizeDeps: { include: ["@astrojs/preact/server.js"] } } },
    server: {
      strictPort: true,
    },
  },
})
