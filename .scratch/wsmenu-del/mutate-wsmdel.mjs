// 变异验证（wsmdel 修 bug）：抽掉 width:auto 应当红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
const 文件 = 'packages/server/src/ui.ts'
const 原 = readFileSync(文件, 'utf8')
// 原样抄自 ui.ts（连字符集与样式原文一致，别手抄手改）
const 找 = `'.wsmenu button.wsmdel{flex:none;display:none;width:auto;min-height:0;color:var(--daluo-alias-label-tertiary)}'`
const 换为 = `'.wsmenu button.wsmdel{flex:none;display:none;min-height:0;color:var(--daluo-alias-label-tertiary)}'`
if (!原.includes(找)) throw new Error('锚点没找到')
writeFileSync(文件, 原.replace(找, 换为))
let out = '', status = 1
try {
  out = execSync('npx vitest run packages/server/test/ui-dsh-metrics.test.ts --reporter=basic', { encoding: 'utf8', stdio: 'pipe' })
  status = 0
} catch (e) {
  status = e.status ?? 1
  out = `${e.stdout ?? ''}${e.stderr ?? ''}`
}
writeFileSync(文件, 原)
const red = status !== 0
console.log(`${red ? '✓ 红' : '✗✗ 没红'}  抽掉 width:auto ⇒ 退出码 ${status}`)
console.log(red ? '结论：width:auto 这一笔是必须的（抽掉就红）' : '结论：抽掉 width:auto 判据没红——这条判据没抓到 bug')
