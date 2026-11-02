import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 前端构建（`spec/web-frontend.md` 决策 1/3/5）：
 * - **base 固定 `/app/`**（不是 `/app/assets/`）：外壳里写的资源 URL = base + `assets/`（Vite 的
 *   `build.assetsDir` 缺省就是 `assets`），所以 `/app/` ⇒ `/app/assets/index-<hash>.js`，正好落在
 *   server 的 `GET /app/assets/:file`（`packages/server/src/web.ts`）上。新前端收在 `/app` 之下是
 *   为了共存期不与根静态面互相截胡（决策 3）。**写成 `/app/assets/` 会叠成
 *   `/app/assets/assets/index-*.js`**（真跑抓到过）；写成 `/` 又会与将来的根静态面混在一起。
 * - `modulePreload.polyfill` 关掉：CSP 是 `script-src 'self'`，产物里**不允许出现内联脚本**，
 *   这个 polyfill 会给 index.html 插一段内联 `<script>`（Vite 7 仍然如此），关掉保证外壳零内联；
 * - 不引 source map 到产物（本地应用，不需要把源码体积翻倍）。
 */
export default defineConfig({
  plugins: [react()],
  base: '/app/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
})
