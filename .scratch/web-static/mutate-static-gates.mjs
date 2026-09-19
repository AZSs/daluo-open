// 变异验证：static 这一片的每道门都要**能被违反样本打红**（本仓硬要求「闸必红过」）。
// 每条变异只动一处，跑 static.test.ts，记退出码；全部跑完还原并逐字节比对。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const STATIC = 'packages/server/src/static.ts'
const SERVER = 'packages/server/src/server.ts'
const 原 = { [STATIC]: readFileSync(STATIC, 'utf8'), [SERVER]: readFileSync(SERVER, 'utf8') }

/** 单行锚点替换（避开 CRLF 的多行匹配坑）。 */
const 换 = (file, 找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到（${file}）：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 变异 = [
  { 名: '关掉「点段」门（`.` / `..` 放行）', 文件: STATIC, 改: 换(STATIC, "if (解 === '.' || 解 === '..')", 'if (false)') },
  {
    名: '关掉「段内分隔符/冒号/NUL」门',
    文件: STATIC,
    改: (s) => s
      .replace("if (seg.includes('/')) return '解码后含 /'", 'if (false) return')
      .replace("if (seg.includes('\\\\')) return '含反斜杠（Windows 上是分隔符）'", 'if (false) return')
      .replace("if (seg.includes(':')) return '含冒号（NTFS 数据流）'", 'if (false) return'),
  },
  { 名: '**不解码**（把「先解码再判」换成「先判后解码」那类错）', 文件: STATIC, 改: 换(STATIC, '解 = decodeURIComponent(raw)', '解 = raw') },
  {
    名: '段对齐降级（`/app` 也吃 `/apple`）',
    文件: STATIC,
    改: 换(STATIC, "const 命中 = 前缀 === '/' || pathname === 前缀 || pathname.startsWith(前缀 + '/')", "const 命中 = 前缀 === '/' || pathname.startsWith(前缀)"),
  },
  {
    名: '**关掉第 5 道门（realpath 包含判定）**——这道不红就等于文件面敞着',
    文件: STATIC,
    改: 换(STATIC, 'if (!(real === realRoot || real.startsWith(realRoot + sep))) return undefined', 'if (false) return undefined'),
  },
  {
    名: 'MIME 认不出时猜 text/html（存储型 XSS 的经典入口）',
    文件: STATIC,
    改: 换(STATIC, 'return MIME_BY_EXT[extname(fileName).toLowerCase()] ?? DEFAULT_STATIC_MIME', "return MIME_BY_EXT[extname(fileName).toLowerCase()] ?? 'text/html; charset=utf-8'"),
  },
  { 名: '收下非 ASCII 前缀（留下永远配不上的挂载）', 文件: STATIC, 改: 换(STATIC, 'if (c > 0x7e || c < 0x21) return undefined', 'if (false) return undefined') },
  { 名: '关掉文件大小上限（413 分支）', 文件: STATIC, 改: 换(STATIC, "if (st.size > maxBytes) return { ok: false, 原因: 'too-large' }", 'if (false) return { ok: false, 原因: \'too-large\' }') },
  { 名: 'nosniff 头拿掉', 文件: SERVER, 改: 换(SERVER, "'x-content-type-options': 'nosniff',", "'x-content-type-options': 'nosniff-off',") },
  { 名: '静态面**抢到**路由表前面（API 被 SPA 吃掉）', 文件: SERVER, 改: (s) => {
      // 上一版变异（只交换两个 return）**没红，但那是变异无效**：`静态` 只在表未命中时才计算
      // （`命中 === null &&`），表命中时它恒为 undefined ⇒ 交换顺序什么也没发生。
      // 真正的"静态优先"要两处一起动：①表命中时也算静态 ②先回静态。
      const 条 = '命中 === null && (method === \'GET\' || method === \'HEAD\') ? matchStaticMount(staticMounts, url.pathname) : undefined'
      if (!s.includes(条)) throw new Error('锚点没找到（静态匹配条件）')
      const 后 = s.replace(条, "(method === 'GET' || method === 'HEAD') ? matchStaticMount(staticMounts, url.pathname) : undefined")
      const re = /(      if \(命中 !== null\) return await 命中\.route\.run\([^\n]*\n)(      if \(静态 !== undefined\) return await serveStatic\([^\n]*\n)/
      if (!re.test(后)) throw new Error('锚点没找到（派发两行）')
      return 后.replace(re, '$2$1')
    } },
  { 名: '认证档缺省变 public（免认证成了默认行为）', 文件: SERVER, 改: 换(SERVER, "const 免认证 = 命中 !== null ? 命中.route.auth === 'public' : 静态?.mount.auth === 'public'", 'const 免认证 = true') },
]

const 跑 = () => {
  try {
    const out = execSync('npx vitest run packages/server/test/static.test.ts --reporter=basic', { encoding: 'utf8', stdio: 'pipe' })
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
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → 退出码 ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of [STATIC, SERVER]) writeFileSync(f, 原[f])
  const 一致 = [STATIC, SERVER].every((f) => readFileSync(f, 'utf8') === 原[f])
  const 尾 = 跑()
  console.log(`\n已还原：逐字节一致 = ${一致}；还原后基线退出码 = ${尾.码}（期望 0）`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
