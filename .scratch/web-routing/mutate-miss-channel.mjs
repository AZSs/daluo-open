// 变异验证 server.test.ts 里新增的两条（miss 分支两条通道同口径 + 反泄漏仍成立）。
// 变异点都在派发那行：`命中 === null ? 'any' : ...`。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const p = 'packages/server/src/server.ts'
const 原文 = readFileSync(p, 'utf8')

const 变异 = [
  {
    名: "退回旧口径：miss 分支只认 cookie（有效 Bearer ⇒ 401，不是 404）",
    改: (s) => {
      const 后 = s.replace("验过(命中 === null ? 'any' :", "验过(命中 === null ? 'cookie' :")
      if (后 === s) throw new Error('变异没生效（锚点没中找到）')
      return 后
    },
  },
  {
    名: '反泄漏破了：miss 分支干脆不验凭证（无凭证的未知路径 ⇒ 404，泄漏路径存在性）',
    改: (s) => {
      // 上一版变异（把 'any' 换成 'never'）**没红，但那是变异无效**：`验过()` 的兜底分支是
      // `return cookieOk || bearerOk`，传任何非 cookie/bearer 的档位都等价于 'any'，行为没变。
      // 真正破反泄漏要动**判断结构**：让 miss（命中 === null）根本不进凭证检查。
      const 锚 = '      if (!验过(命中 === null ? \'any\' : (命中.route.auth as \'cookie\' | \'bearer\' | \'any\'))) {'
      if (!s.includes(锚)) throw new Error('锚点没找到')
      return s.replace(锚, '      if (命中 !== null && !验过(命中.route.auth as \'cookie\' | \'bearer\' | \'any\')) {')
    },
  },
]

function 跑() {
  try {
    const out = execSync('npx vitest run packages/server/test/server.test.ts --reporter=basic', {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

try {
  const 基线 = 跑()
  console.log(`基线：退出码 = ${基线.码}（期望 0）`)
  for (const m of 变异) {
    writeFileSync(p, m.改(原文))
    const { 码, out } = 跑()
    const 概要 = (out.match(/Tests\s+.*/) ?? [''])[0].replace(/\x1b\[[0-9;]*m/g, '').trim()
    const 断言 = [...out.matchAll(/AssertionError: (.{0,80})/g)].map((x) => x[1].replace(/[^\x20-\x7e\u4e00-\u9fff]/g, ' ').trim())
    console.log(`\n【${m.名}】`)
    console.log(`  退出码 = ${码}（期望非 0）  ${概要}`)
    console.log(`  失败断言：${断言.length ? 断言.join(' | ') : '(见上方)'}`)
    if (码 === 0) console.log('  ✗✗ 闸没红')
  }
} finally {
  writeFileSync(p, 原文)
  console.log(`\n已还原 server.ts：逐字节一致 = ${readFileSync(p, 'utf8') === 原文}`)
  console.log(`还原后基线：退出码 = ${跑().码}（期望 0）`)
}
