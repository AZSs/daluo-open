import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.tsx'
import { 启动客户端插件 } from './pluginClient/runtime.ts'
import './styles/app.css'

const root = document.getElementById('root')
if (root === null) throw new Error('找不到 #root：index.html 与 main.tsx 不同步')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// 客户端插件（`spec/plugin-client.md`）：页面起来后拉清单、动态 import 同源 ESM。
// 失败逐条打到控制台（一个坏插件不拖垮页面；空清单 = 什么都不做）。
void 启动客户端插件().then((结果) => {
  if (结果.失败.length > 0) console.warn('[client-plugin] 部分客户端插件未加载：', 结果.失败)
}).catch((error: unknown) => {
  console.warn('[client-plugin] 运行时启动失败：', error)
})
