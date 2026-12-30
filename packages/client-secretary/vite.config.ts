import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Where the dev server forwards /api calls: the api-gateway started with its
// own `pnpm dev`. Override when the API runs on another port or machine, e.g.
// `API_PROXY_TARGET=http://127.0.0.1:8080 pnpm dev`.
const apiProxyTarget = process.env.API_PROXY_TARGET || 'http://127.0.0.1:3000'

const config = defineConfig({
  resolve: { tsconfigPaths: true },
  server: {
    // Object form on purpose: Vite's string shorthand sets changeOrigin: true,
    // which rewrites Host to the API's address. The API's CSRF guard compares
    // Origin with Host, so every sign-in and save would be refused with
    // CROSS_ORIGIN_REFUSED. Host must stay the dev server's own.
    proxy: { '/api': { target: apiProxyTarget, changeOrigin: false } },
  },
  plugins: [
    devtools(),
    tailwindcss(),
    // SPA mode: the build emits a static shell (dist/client/_shell.html) plus
    // assets, served by api-gateway. Nothing is rendered on a server at
    // runtime — loaders, beforeLoad and redirects all run in the browser.
    tanstackStart({ spa: { enabled: true } }),
    viteReact(),
  ],
})

export default config
