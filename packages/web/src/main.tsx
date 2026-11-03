import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from './App.tsx'
import './styles/app.css'

const root = document.getElementById('root')
if (root === null) throw new Error('找不到 #root：index.html 与 main.tsx 不同步')

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
