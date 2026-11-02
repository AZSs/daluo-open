import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * 前端构建（`spec/web-frontend.md` 决策 1/3/5）：
 * - **base 固定 `/`**：P6 之后 React 前端就是 `GET /` 的唯一页面，资源 URL = `/assets/index-<hash>.js`
 *   直接落在 server 的 `GET /assets/:file`（`packages/server/src/web.ts`）上。共存期曾用
 *   `/app/`（不与根静态面截胡，决策 3）；旧页删掉后那条理由消失。
 *   **写成 `/app/assets/` 会叠成 `/app/assets/assets/index-*.js`**（真跑抓到过）。
 * - `modulePreload.polyfill` 关掉：CSP 是 `script-src 'self'`，产物里**不允许出现内联脚本**，
 *   这个 polyfill 会给 index.html 插一段内联 `<script>`（Vite 7 仍然如此），关掉保证外壳零内联；
 * - 不引 source map 到产物（本地应用，不需要把源码体积翻倍）。
 */
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
})
