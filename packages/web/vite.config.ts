import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 产物由 `packages/server/src/web.ts` 以 `GET /` + `GET /assets/*` 服务，base 必须是 '/'。
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: { outDir: 'dist', emptyOutDir: true },
})
