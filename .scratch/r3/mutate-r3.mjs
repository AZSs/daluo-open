// 变异验证：R3（统一错误契约）的每道门都要能被违反样本打红。
// 其中一条是**类型门**（`FileApiError.code: ErrorCode`）——它靠 tsc 报错，不靠 vitest，
// 所以这里对它的"红"判据是"tsc 输出里出现 ErrorCode 相关错误"，而不是退出码
// （本仓 tsc 恒定有一条环境错 `Cannot find module '@xterm/headless'`，退出码永远是 1）。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const EC = 'packages/server/src/error-codes.ts'
const SRV = 'packages/server/src/server.ts'
const FIL = 'packages/server/src/files.ts'
const 文件 = [EC, SRV, FIL]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 80)}`)
  return s.replace(找, 换为)
}

const 测 = 'packages/server/test/error-contract.test.ts'
const 全测 = 'packages/server/test/error-contract.test.ts packages/server/test/files.test.ts'
// 注：`全测` 含 files.test.ts 的 **2 条环境失败**（软链 EPERM，与本次无关）⇒ 它的"红"判据只看退出码非零；
// 而"还原后基线 = 0"必须拿**只含本片判据**的 `测` 去断（否则恒非零，看不出真回归）。

const 变异 = [
  { 名: 'R3①json() 不补码（响应回到"时有时无"）', 文件: SRV, 测: 全测, 改: 换('  return new Response(JSON.stringify(withErrorCode(status, body)), {', '  return new Response(JSON.stringify(body), {') },
  { 名: 'R3②只有 4xx 补、5xx 不补', 文件: EC, 测: 全测, 改: 换('  if (status < 400) return body // 成功响应不带 code（决策 6）', '  if (status < 400 || status >= 500) return body') },
  { 名: 'R3③显式码不校验（野码照发）', 文件: EC, 测: 全测, 改: 换('    if (!isErrorCode(显式)) {', '    if (false) {') },
  { 名: 'R3④状态码没缺省码时静默放过', 文件: EC, 测: 全测, 改: 换('  if (缺省 === undefined) {', '  if (false) {') },
  { 名: 'R3⑤2xx 也塞 code（成功响应被污染）', 文件: EC, 测: 全测, 改: 换('  if (status < 400) return body // 成功响应不带 code（决策 6）', '  if (status < 200) return body') },
  { 名: 'R3⑥405 的码退回 bad-request（与状态码矛盾）', 文件: SRV, 测: 全测, 改: 换("return json(405, { error: 'method not allowed', code: 'method-not-allowed' })", "return json(405, { error: 'method not allowed', code: 'bad-request' })") },
  { 名: 'R3⑦适配器的 413 绕开漏斗（裸 JSON）', 文件: SRV, 测: 全测, 改: 换('res.end(JSON.stringify(withErrorCode(413, { error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` })))', 'res.end(JSON.stringify({ error: `请求体超过 ${MAX_BODY_BYTES} 字节上限` }))') },
  { 名: 'R3⑧词表删一项（busy）但代码还在用', 文件: EC, 测: 全测, 改: 换("  'busy',", '') },
  { 名: 'R3⑨映射表删一项（413）但代码还在用', 文件: EC, 测: 全测, 改: 换("  413: 'payload-too-large',", '') },
  { 名: 'R3⑩files.ts 的 413 退回旧名 too-large', 文件: FIL, 测: 全测, 改: 换("throw new FileApiError(413, 'payload-too-large',", "throw new FileApiError(413, 'too-large',") },
  { 名: 'R3⑪类型门：往 files.ts 塞一个词表外的码（该由 tsc 报，不由 vitest）', 文件: FIL, 测: 'tsc', 改: 换("throw new FileApiError(415, 'not-text',", "throw new FileApiError(415, 'nope-code',") },
]

const 跑vitest = (目标) => {
  try {
    const out = execSync(`npx vitest run ${目标} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 跑tsc = () => {
  try {
    const out = execSync('npx tsc --noEmit', { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    if (m.测 === 'tsc') {
      const { out } = 跑tsc()
      // tsc 报的是**展开后的联合**（`not assignable to parameter of type '"disabled" | "bad-request" | …'`），
      // **不含别名 `ErrorCode`**——所以判据认「files.ts 上报了 TS 错误」，别认别名（第一版认别名 ⇒ 误报"没红"）
      const 红 = /packages[\\/]server[\\/]src[\\/]files\.ts\(\d+,\d+\): error TS\d+/.test(out)
      if (!红) 全红 = false
      const 错行 = out.split('\n').find((l) => l.includes('files.ts(') && l.includes('error TS')) ?? '(没找到 files.ts 的 tsc 错误)'
      console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → tsc: ${错行.trim().slice(0, 120)}`)
    } else {
      const { 码, out } = 跑vitest(m.测)
      const 红 = 码 !== 0
      if (!红) 全红 = false
      console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → 退出码 ${码}  ${概要(out)}`)
    }
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑vitest(测)
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
