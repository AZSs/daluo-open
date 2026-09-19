// 变异验证：R15/R16/R17 的每道门都要能被违反样本打红（本仓硬要求「闸必红过」）。
// 每条变异只动一处，跑**相关**测试文件，记退出码；跑完还原并逐字节比对。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const FS = 'packages/core/src/skill/fs-provider.ts'
const POLICY = 'packages/core/src/agent/policy.ts'
const ESCAPE = 'packages/core/src/agent/bash-escape.ts'
const SANDBOX = 'packages/core/src/agent/tools/sandbox.ts'
const SERVER = 'packages/server/src/server.ts'
const 文件 = [FS, POLICY, ESCAPE, SANDBOX, SERVER]
const 原 = Object.fromEntries(文件.map((f) => [f, readFileSync(f, 'utf8')]))

const 换 = (找, 换为) => (s) => {
  if (!s.includes(找)) throw new Error(`锚点没找到：${找.slice(0, 70)}`)
  return s.replace(找, 换为)
}

const 技能测 = 'packages/server/test/skills-portability.test.ts'
const 策略测 = 'packages/core/test/agent/policy.test.ts'
const 沙箱测 = 'packages/core/test/agent/sandbox-c4.test.ts'
const 逃逸测 = 'packages/core/test/agent/bash-escape.test.ts'

const 变异 = [
  // ── R17 ──────────────────────────────────────────────────────────────────
  { 名: 'R17①块标量不认了（`>-` 按标量留下字面量）', 文件: FS, 测: 技能测, 改: 换('const 块 = BLOCK_SCALAR_RE.exec(值原文.trim())', 'const 块 = null') },
  { 名: 'R17②折叠与字面**搞反**（`>` 当字面、`|` 当折叠）', 文件: FS, 测: 技能测, 改: 换("const 折叠 = 块[1] === '>'", "const 折叠 = 块[1] === '|'") },
  { 名: 'R17③去尾标志被忽略（`-` 不再去掉结尾换行）', 文件: FS, 测: 技能测, 改: 换('const 去尾 = 块[2] === \'-\'', 'const 去尾 = false') },
  { 名: 'R17④内联列表不解析（`[a, b]` 当标量）', 文件: FS, 测: 技能测, 改: 换("if (!t.startsWith('[') || !t.endsWith(']')) return undefined", 'return undefined') },
  { 名: 'R17⑤块式列表不解析（`- 项` 全丢）', 文件: FS, 测: 技能测, 改: 换("if (!续t.startsWith('-')) break", 'break') },
  {
    名: 'R17⑥续行**缩进判据**去掉（顶层键被吞进块）',
    文件: FS,
    测: 技能测,
    // 单行锚点（这个仓是 CRLF，多行锚点会栽）：第一次出现的是块标量分支那条
    改: 换('if (续缩进 <= 缩进) break', 'if (false) break'),
  },
  { 名: 'R17⑦metadata 不送到候选上（解析了但没读者）', 文件: FS, 测: 技能测, 改: 换('          metadata: parsed.metadata,', '') },

  // ── R15 ──────────────────────────────────────────────────────────────────
  { 名: 'R15①附加根排到默认根**之后**（产品仓的技能不再优先）', 文件: FS, 测: 技能测, 改: (s) => {
      // 两个单行替换（CRLF 安全）：先摘掉附加根那行，再把它贴到最后一条默认根之后
      const 行 = '      ...(opts.extraRoots ?? []),'
      const 末 = "      { dir: join(home, '.claude', 'skills'), source: 'claude-user' },"
      if (!s.includes(行) || !s.includes(末)) throw new Error('锚点没找到（附加根 / 末条默认根）')
      return s.replace(行, '').replace(末, 末 + '\n' + 行)
    } },
  { 名: 'R15②`skills`+`skillRoots` 同时给不再 warn（静默吞掉配置）', 文件: SERVER, 测: 技能测, 改: 换("    console.warn('[daluo] skills 与 skillRoots 同时给了：用 skills（整条接管优先于加根）')", '    void 0') },
  { 名: 'R15③env 不过滤相对路径（基准随 cwd 漂）', 文件: FS, 测: 技能测, 改: 换(".filter((s) => s !== '' && isAbsolute(s))", ".filter((s) => s !== '')") },
  { 名: 'R15④**server 不把技能传进 run**（R15 的实质缺口退回去）', 文件: SERVER, 测: 技能测, 改: 换('...(runSkills === undefined ? {} : { skills: runSkills }),', '') },

  // ── R16 ──────────────────────────────────────────────────────────────────
  { 名: 'R16①**写工具也认只读白名单**（给技能目录开了写口子）★', 文件: POLICY, 测: 策略测, 改: 换('const 可及根 = 只读工具 ? [config.cwd, ...(config.readOnlyRoots ?? [])] : [config.cwd]', 'const 可及根 = [config.cwd, ...(config.readOnlyRoots ?? [])]') },
  { 名: 'R16②策略不再把 readOnlyRoots 交给 bash 判（白名单对 bash 失效）', 文件: POLICY, 测: 策略测, 改: (s) => {
      // **两处调用都要改**：一处是 plan 模式分支、一处是主 bash 分支。第一版只替换了第一处
      // （`String.replace` 默认只换一次）⇒ 主路仍带白名单，判据自然不红——那是**变异无效**，
      // 不是闸弱（同款坑在 R17⑥ 也踩过一次，故这里显式 split/join 全改）。
      const 找 = 'inspectBashEscape(command, config.cwd, config.readOnlyRoots)'
      if (!s.includes(找)) throw new Error('锚点没找到')
      return s.split(找).join('inspectBashEscape(command, config.cwd)')
    } },
  { 名: 'R16③bash 判忽略额外根（等同把白名单关掉）', 文件: ESCAPE, 测: 逃逸测, 改: 换('const 根 = allowedRoots !== undefined && allowedRoots.length > 0 ? [cwd, ...allowedRoots] : [cwd]', 'const 根 = [cwd]') },
  { 名: 'R16④bwrap 用可写绑定挂技能根（只读变可写）', 文件: SANDBOX, 测: 沙箱测, 改: 换("...(opts.readOnlyRoots ?? []).flatMap((root) => ['--ro-bind', root, root]),", "...(opts.readOnlyRoots ?? []).flatMap((root) => ['--bind', root, root]),") },
  { 名: 'R16⑤seatbelt 的 deny 排到 allow workspace **之前**（后写覆盖 ⇒ deny 失效）', 文件: SANDBOX, 测: 沙箱测, 改: (s) => {
      const 行 = '(allow file-write* (subpath "${workspace}"))'
      const deny = '${(opts.readOnlyRoots ?? []).map((root) => `\\n(deny file-write* (subpath "${root}"))`).join(\'\')}'
      if (!s.includes(行) || !s.includes(deny)) throw new Error('锚点没找到（profile 那两段）')
      return s.replace(行 + deny, deny + '\n' + 行)
    } },
]

const 跑 = (测) => {
  try {
    const out = execSync(`npx vitest run ${测} --reporter=basic`, { encoding: 'utf8', stdio: 'pipe' })
    return { 码: 0, out }
  } catch (e) {
    return { 码: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}
const 概要 = (out) => ((out.match(/Tests\s+.*/) ?? [''])[0] ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()

let 全红 = true
try {
  for (const m of 变异) {
    writeFileSync(m.文件, m.改(原[m.文件]))
    const { 码, out } = 跑(m.测)
    const 红 = 码 !== 0
    if (!红) 全红 = false
    console.log(`${红 ? '✓ 红' : '✗✗ 没红'}  ${m.名}  → ${码}  ${概要(out)}`)
    writeFileSync(m.文件, 原[m.文件])
  }
} finally {
  for (const f of 文件) writeFileSync(f, 原[f])
  const 一致 = 文件.every((f) => readFileSync(f, 'utf8') === 原[f])
  const 尾 = 跑(`${技能测} ${策略测} ${沙箱测} ${逃逸测}`)
  console.log(`\n已还原：逐字节一致 = ${一致}；还原后基线 = ${尾.码}（期望 0）  ${概要(尾.out)}`)
  console.log(全红 ? '结论：每条变异都真红 ✓' : '结论：有变异没红 ✗（上面标了）')
}
