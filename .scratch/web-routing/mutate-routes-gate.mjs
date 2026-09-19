// 变异验证：routes.test.ts 里新改的三条断言必须**能被违反样本打红**（本仓硬要求：闸必红过）。
// 每次改一处 → 跑该测试文件 → 记退出码与失败名 → 还原。全程用正则（CRLF 感知），别用跨行字面量。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const p = 'packages/server/src/server.ts'
const 原文 = readFileSync(p, 'utf8')

const 变异 = [
  {
    名: 'C1 `/health` 的 auth 从 public 改成 any（免认证声明被破坏）',
    改: (s) => {
      const 后 = s.replace(/(path: '\/health',\r?\n {6}auth: ')public(',)/, '$1any$2')
      if (后 === s) throw new Error('变异没生效（锚点没中找到）')
      return 后
    },
  },
  {
    名: 'C2 把端点 if 加回顶层派发（兼容层复活）',
    改: (s) => {
      const 锚 = '      const 命中 = endpointRoutes.match(method, url.pathname)'
      if (!s.includes(锚)) throw new Error('锚点没找到')
      const 插 = "      if (method === 'GET' && url.pathname === '/health') return json(200, { ok: true })\r\n"
      return s.replace(锚, 插 + 锚)
    },
  },
  {
    名: 'C3 表里出现两条 `/health`（双路）',
    改: (s) => {
      const 后 = s.replace("path: '/auth',", "path: '/health',")
      if (后 === s) throw new Error('变异没生效')
      return 后
    },
  },
  {
    // R2 起端点定义与建表分开了（`ui: false` 要先摘两条再建表），锚点断言跟着改——
    // 这条证明**新锚点不是摆设**（改名就必须红）
    名: 'C4 端点定义数组改名（"表真的建了"那条锚点必须红）',
    改: (s) => {
      const 后 = s.replace('const 端点定义: RouteDef[] = [', 'const 端点定义换了个名: RouteDef[] = [')
      if (后 === s) throw new Error('变异没生效')
      return 后
    },
  },
]

function 跑() {
  try {
    const out = execSync('npx vitest run packages/server/test/routes.test.ts --reporter=basic', {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

try {
  for (const m of 变异) {
    writeFileSync(p, m.改(原文))
    const { 码, out } = 跑()
    const 断言失败 = [...out.matchAll(/AssertionError: (.{0,90})/g)].map((x) => x[1].replace(/\s+/g, ' ').trim())
    const 概要 = (out.match(/Tests\s+.*/) ?? [''])[0].replace(/\x1b\[[0-9;]*m/g, '').trim()
    console.log(`\n【${m.名}】`)
    console.log(`  退出码 = ${码}（期望非 0）  ${概要}`)
    console.log(`  失败断言：${断言失败.length ? 断言失败.join(' | ') : '(无 AssertionError，见上方输出)'}`)
    if (码 === 0) console.log('  ✗✗ 闸没红 —— 这条断言是假绿')
  }
} finally {
  writeFileSync(p, 原文)
  console.log('\n已还原 server.ts（逐字节比对见下）')
}

const 还原后 = readFileSync(p, 'utf8')
console.log(`还原一致：${还原后 === 原文}`)
const { 码 } = 跑()
console.log(`还原后基线：退出码 = ${码}（期望 0）`)
