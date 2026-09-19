import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
const src = readFileSync(p, 'utf8')
const 锚 = src.indexOf('提供方连接（spec/web-ui.md 决策 42）')
const start = 锚 < 0 ? -1 : src.lastIndexOf('/**', 锚)
const endMark = "  /** 新会话默认模型：写 settings 的 'models.default'"
const end = src.indexOf(endMark)
if (start < 0 || end <= start) { console.error('定位失败'); process.exit(3) }

const 新块 = readFileSync('.scratch/ui-scale/new-provider-block.txt', 'utf8')
// 阳性核对：新块必须含这些新符号（少一个都说明文件写坏了）
const 必须有 = ['renderProviderDetail', 'pvModelRow',  'windowBadge', "$('pv-add').onclick"]
for (const k of 必须有) {
  if (!新块.includes(k)) { console.error('新块缺：' + k); process.exit(3) }
}
// 反方向：旧块里那些 id 不该再被引用（否则就是漏改的接线点）
const 旧引用 = ["$('pv-name')", "$('pv-baseurl')", "$('pv-save')", "$('pv-cancel')", "$('pv-test').onclick", 'pvFillInputs']
writeFileSync(p, src.slice(0, start) + 新块 + src.slice(end))
console.log('已替换：旧 ' + src.slice(start, end).split('\n').length + ' 行 → 新 ' + 新块.split('\n').length + ' 行')
console.log('替换后仍引用旧 id 的地方：')
const 之后 = readFileSync(p, 'utf8')
for (const k of 旧引用) {
  const n = 之后.split(k).length - 1
  console.log('  ' + k + ' × ' + n)
}
