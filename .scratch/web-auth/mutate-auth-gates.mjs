// 变异验证：R5/R6 这一片的每道门都要能被违反样本打红（本仓硬要求「闸必红过」）。
// 每条只动一处，跑 auth.test.ts，记退出码；跑完还原并逐字节比对。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const AUTH = 'packages/server/src/auth.ts'
const ROUTES = 'packages/server/src/routes.ts'
const SERVER = 'packages/server/src/server.ts'
const 原 = { [AUTH]: readFileSync(AUTH, 'utf8'), [ROUTES]: readFileSync(ROUTES, 'utf8'), [SERVER]: readFileSync(SERVER, 'utf8') }

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 变异 = [
  { 名: '①档位与通道不相配也放行（cookie 档被 Bearer 身份走通）', 文件: AUTH, 改: 换('if (要通道 !== undefined && input.verified.via !== 要通道) {', 'if (false) {') },
  { 名: '②没身份回 403（该 401）——"你是谁"没答上来却报权限不足', 文件: AUTH, 改: 换("return { ok: false, status: 401, reason: '未授权：先 POST /auth", "return { ok: false, status: 403, reason: '未授权：先 POST /auth") },
  { 名: '③缺角色回 401（该 403）——401/403 分界塌掉', 文件: AUTH, 改: 换('return { ok: false, status: 403, reason: `权限不足', 'return { ok: false, status: 401, reason: `权限不足') },
  { 名: '④roles 根本不检查（声明了角色也没用）', 文件: AUTH, 改: 换('if (缺.length > 0) {', 'if (false) {') },
  { 名: '⑤cookie 通道判定失效（签名/有效期都不看了）', 文件: AUTH, 改: 换('if (verifySession(opts.launchToken, cookies[SESSION_COOKIE], opts.now())) {', 'if (false) {') },
  { 名: '⑥Bearer 通道谁都给过（安全洞）', 文件: AUTH, 改: 换("if (auth.startsWith('Bearer ') && sameToken(auth.slice('Bearer '.length), opts.launchToken)) {", "if (auth.startsWith('Bearer ')) {") },
  {
    名: '⑦cookie 与 bearer 的**优先次序**被颠倒（决策 6）',
    文件: AUTH,
    改: (s) => {
      const re = /(    if \(verifySession[\s\S]*?\n    \}\n)(    const auth = request\.headers\.get\('authorization'\) \?\? ''\n)(    if \(auth\.startsWith[\s\S]*?\n    \}\n)/
      if (!re.test(s)) throw new Error('锚点没找到（两条通道）')
      return s.replace(re, '$2$3$1')
    },
  },
  { 名: '⑧public + roles 的配置校验拿掉（留下一条恒 403 的路由）', 文件: ROUTES, 改: 换('if (d.auth === \'public\' && (d.roles?.length ?? 0) > 0) {', 'if (false) {') },
  { 名: '⑨装配方注入的路由被丢掉（R1 的核心承诺失效）', 文件: SERVER, 改: (s) => {
      // **CRLF**：锚点别带裸 `\n`（server.ts 行尾是 \r\n，精确比会返 -1——这个仓的老坑）
      const re = /    \.\.\.\(opts\.routes \?\? \[\]\),\r?\n/
      if (!re.test(s)) throw new Error('锚点没找到（注入路由那行）')
      return s.replace(re, '')
    } },
  {
    名: '⑩注入的路由排到内建**后面**（覆盖不了内建）',
    文件: SERVER,
    改: (s) => {
      const re = /(    \.\.\.\(opts\.routes \?\? \[\]\),\r?\n)(    \.\.\.\(uiEnabled \? 端点定义[\s\S]*?\n)/
      if (!re.test(s)) throw new Error('锚点没找到（两行展开）')
      return s.replace(re, '$2$1')
    },
  },
  { 名: '⑪`handle.routes` 自审视图回空（装配方看不见真实顺序）', 文件: SERVER, 改: 换('routes: endpointRoutes.list(),', 'routes: [],') },
  { 名: '⑫principal 不递给处理器（R5 的核心承诺失效）', 文件: SERVER, 改: 换('...(身份 === undefined ? {} : { principal: 身份 })', '...(undefined ? {} : {})') },
  { 名: '⑬public 路由也去调验证器（决策 3 失效：热路径网络往返 + 副作用）', 文件: SERVER, 改: 换('      if (!免认证) {', '      if (true) {') },
  { 名: '⑭验证器抛异常直接往外抛（伪造凭证变成 500）', 文件: SERVER, 改: 换('          认过 = undefined', "          throw new Error('verifier 抛出去了')") },
]

const 跑 = () => {
  try {
    const out = execSync('npx vitest run packages/server/test/auth.test.ts --reporter=basic', { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  const 基 = 跑()
  console.log(`基线：退出码 = ${基.码}（期望 0）  ${概要(基.out)}`)
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    const { 码, out } = 跑()
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of [AUTH, ROUTES, SERVER]) writeFileSync(f, 原[f])
  const 一致 = [AUTH, ROUTES, SERVER].every((f) => readFileSync(f, 'utf8') === 原[f])
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${一致}；还原后基线 = ${尾.码}（期望 0）`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
