import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把旧的「提供方表单」那一段 JS 换成新的「左右两栏 + 详情卡」实现（spec/web-ui.md 决策 64）。
 * 用脚本替换而不是手写 Edit：这一段有 100+ 行，且里面全是 `$('pv-xxx')` 字面量——
 * 手抄一遍必然漏一两处，而漏的那处只会在活体上现形（本仓栽过多次）。
 */
const p = 'packages/server/src/ui.ts'
const src = readFileSync(p, 'utf8')

const 锚 = src.indexOf('提供方连接（spec/web-ui.md 决策 42）')
const start = 锚 < 0 ? -1 : src.lastIndexOf('/**', 锚)
const endMark = "  /** 新会话默认模型：写 settings 的 'models.default'"
const end = src.indexOf(endMark)
if (start < 0 || end < 0 || end <= start) {
  console.error('定位失败：start=' + start + ' end=' + end)
  process.exit(3)
}
const old = src.slice(start, end)
// 阳性核对：旧块必须真的含这些（否则说明定位漂了，替换会伤到别处）
for (const 必须 in { 0: 0 }) void 必须
const 命中 = ["$('pv-save').onclick", "$('pv-testresult')", 'renderProviderList'].filter((k) => old.includes(k))
if (命中.length !== 3) {
  console.error('旧块内容不对，只命中 ' + 命中.length + ' / 3：' + JSON.stringify(命中))
  process.exit(3)
}
console.log('旧块 ' + old.split('\n').length + ' 行，已定位（阳性核对 3/3）')
writeFileSync('.scratch/ui-scale/old-provider-block.txt', old)
