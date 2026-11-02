import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.tsx'
import { brandFaviconHref } from './brand.ts'
// 样式层是**逐字搬过来**的旧 `page.css`（令牌 + 布局 + 组件皮肤）：迁移先换渲染层，不重画样式。
// Vite 会把它打成 assets/index-*.css，由 server 以 `/assets/` 静态面发出（`spec/web-frontend.md` 决策 5）。
import './styles/page.css'

/**
 * 浏览器标签页图标（旧页由服务端 HTML `<link rel="icon" href="${brandFaviconHref()}">` 出，
 * `ui/html.ts:26`；P6 删旧页后 React 外壳的 `<head>` 里没有它，这里补上）。
 *
 * 亮/暗**不跟 `data-theme`**，跟旧页逐字一致：favicon 是独立 SVG 文档，暗档由它自带的
 * `@media (prefers-color-scheme:dark)` 决定（`brandFaviconSvg()`；标签条颜色本来就归浏览器/系统管，
 * 不是页内主题）。CSP 的 `img-src data:`（`static.ts:41`）就是为这一条留的——零请求、不新开端点。
 */
function installFavicon(): void {
  const href = brandFaviconHref()
  const existing = document.querySelector('link[rel="icon"]')
  if (existing !== null) {
    existing.setAttribute('href', href)
    return
  }
  const link = document.createElement('link')
  link.rel = 'icon'
  link.href = href
  document.head.appendChild(link)
}
installFavicon()

const root = document.getElementById('root')
if (root === null) throw new Error('页面缺少 #root 挂载点（index.html 被改坏了）')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

/**
 * 页面就绪接缝（`spec/plugin-page.md` 决策 5；旧页 `page.js` 末尾同语义的一条）。
 *
 * 页面侧插件的启动覆盖层靠这个事件交棒：React 的根是异步挂载的，**不能**在 `render()` 之后同步派发
 * （那时 DOM 还没提交，覆盖层会提前撤掉露出空骨架）。用一帧 rAF 等提交完成；插件侧另有 15s 兜底，
 * 所以这里**只派发一次**、失败也不重试。
 */
requestAnimationFrame(() => {
  window.dispatchEvent(new CustomEvent('daluo:page-ready'))
  const 全局 = window as typeof window & { __DALUO_PAGE_READY__?: boolean }
  全局.__DALUO_PAGE_READY__ = true
})
