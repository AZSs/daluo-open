// 变异验证：R4（请求体上限可配）的每道门都要能被违反样本打红。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const RTS = 'packages/server/src/routes.ts'
const SRV = 'packages/server/src/server.ts'
const 文件 = [RTS, SRV]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 80)}`)
  return s.replace(找, 换为)
}

// 锚点一律**单行**（本仓 CRLF：多行锚点里的 \n 对不上 \r\n——本会话第 N 次栽在这，脚本注释留档）
const 测 = 'packages/server/test/body-limit.test.ts'

const 变异 = [
  { 名: 'R4①优先级颠倒：全局压过路由级', 文件: RTS, 改: 换('  if (routeLimit !== undefined) return assertMaxBodyBytes(routeLimit, \'RouteDef\')', '  if (globalLimit !== undefined) return assertMaxBodyBytes(globalLimit, \'DaluoServerOptions\')') },
  { 名: 'R4②非法值不炸（0 当上限 = 什么都传不过）', 文件: RTS, 改: 换('  if (!Number.isInteger(value) || value <= 0) {', '  if (false) {') },
  { 名: 'R4③路由级坏值不在建表时校验', 文件: RTS, 改: 换('    if (d.maxBodyBytes !== undefined) assertMaxBodyBytes(d.maxBodyBytes, `路由 ${d.method} ${d.path}`)', '') },
  { 名: 'R4④适配器仍用兜底常量（路由级形同虚设）', 文件: SRV, 改: 换('        const 本次上限 = handle.maxBodyBytesFor(req.method ?? \'GET\', urlPathnameOf(req.url))', '        const 本次上限 = 1024 * 1024') },
  { 名: 'R4⑤maxBodyBytesFor 不查路由表（永远回缺省）', 文件: SRV, 改: 换('    resolveMaxBodyBytes(endpointRoutes.match(method, pathname)?.route.maxBodyBytes, opts.maxBodyBytes)', '    resolveMaxBodyBytes(undefined, opts.maxBodyBytes)') },
  { 名: 'R4⑥处理器不用解析出来的上限（各写常量）', 文件: SRV, 改: 换("          if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) {", "          if (Buffer.byteLength(raw, 'utf8') > 1024 * 1024) {") },
  { 名: 'R4⑦RouteCtx 不带上限（处理器拿不到那个数）', 文件: SRV, 改: 换('          maxBodyBytes: resolveMaxBodyBytes(命中.route.maxBodyBytes, opts.maxBodyBytes),', '          maxBodyBytes: 1024 * 1024,') },
  { 名: 'R4⑧适配器取的 pathname 带 query（匹配不上，退回缺省）', 文件: SRV, 改: 换("  return new URL(rawUrl ?? '/', 'http://localhost').pathname", "  return rawUrl ?? '/'") },
  { 名: 'R4⑨全局坏值不在装配期炸', 文件: SRV, 改: 换('  void resolveMaxBodyBytes(undefined, opts.maxBodyBytes)', '  void 0') },
]

const 跑 = () => {
  try {
    const out = execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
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
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    if (!红) 全红 = false
    // 「红得不对」的检查：收集期崩（no tests）不算真红
    const 假红 = /no tests|Transform failed|SyntaxError/u.test(out)
    if (红 && 假红) 全红 = false
    console.log(`${红 ? (假红 ? '✗✗ 红得不对（收集期崩）' : '✓ 红') : '✗✗ 没红'}  ${m.名}  → 退出码 ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${文件.every((f) => readFileSync(f, 'utf8') === 原[f])}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 / 红得不对 ✗（上面标了）')
}
