import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json'

// base: './' so the built assets load no matter what path the bridge serves them
// from. The bridge serves dist/ and the pairing URL carries a #fragment.
export default defineConfig({
  base: './',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { host: true, port: 5180 },
  build: { outDir: 'dist', emptyOutDir: true }
})
