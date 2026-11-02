import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.tsx'
// 样式层是**逐字搬过来**的旧 `page.css`（令牌 + 布局 + 组件皮肤）：迁移先换渲染层，不重画样式。
// Vite 会把它打成 assets/index-*.css，由 server 以 `/assets/` 静态面发出（`spec/web-frontend.md` 决策 5）。
import './styles/page.css'

const root = document.getElementById('root')
if (root === null) throw new Error('页面缺少 #root 挂载点（index.html 被改坏了）')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
