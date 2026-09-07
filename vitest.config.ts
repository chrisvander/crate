import { defineConfig } from "vitest/config"

export default defineConfig({
  test: { server: { deps: { inline: [/@tanstack\/react-db/] } } },
  resolve: {
    alias: {
      "react/jsx-runtime": new URL(
        "./packages/web/node_modules/preact/jsx-runtime/dist/jsxRuntime.module.js",
        import.meta.url,
      ).pathname,
      react: new URL(
        "./packages/web/node_modules/preact/compat/dist/compat.module.js",
        import.meta.url,
      ).pathname,
      "astro:actions": new URL("./packages/web/src/test/astro-actions.ts", import.meta.url)
        .pathname,
    },
  },
})
