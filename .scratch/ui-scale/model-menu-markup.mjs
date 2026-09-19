import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/ui.ts'
let s = readFileSync(p, 'utf8')
const 旧 = '<select id="model" title="会话内模型（下一个请求生效）"></select>'
// 自绘座位：按钮（标签 + ▾）+ 浮动面板（**向上开**，同权限档那颗芯片的形态）
const 新 = '<button class="modelseat" id="model" aria-haspopup="menu" aria-expanded="false" title="会话内模型与提供方（下一个请求生效）"><span class="mslabel" id="model-label">模型</span><span class="mscaret">▾</span></button><div class="modelmenu" id="modelmenu" role="menu" hidden></div>'
if (!s.includes(旧)) { console.error('没找到 select'); process.exit(3) }
writeFileSync(p, s.replace(旧, 新))
console.log('已把 <select id="model"> 换成按钮 + 浮动面板')
