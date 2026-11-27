import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  collectSources,
  countLines,
  evaluateBudget,
  evaluateRatchet,
  expiredNotes,
  scanRoots,
  selfTest,
  tightenLedger,
  type BudgetLedger,
} from '../../../../scripts/check-source-budget.ts'

/**
 * 闸：`check:budget`（`scripts/check-source-budget.ts`，spec/source-budget.md）—— **源码预算棘轮**。
 *
 * 为什么值得有这条闸：单文件体积此前**没有任何机械阻力**（实测 `server.ts` 4121 行、`page.js` 7350 行，
 * 6 个文件超 800 而全仓没有一条体积判据）。大文件同时放大 review 面 / 定位面 / 冲突面。
 *
 * 判据形态照 `packages/server/test/check-templates.test.ts`（闸的既有判据范式）：
 * **起真子进程跑闸断言退出码** + **调导出的纯函数断言判定**；fixture 一律用临时目录，
 * 不依赖本仓现状（同 `packages/core/test/scripts/code-graph-indexer.test.ts`）。
 *
 * ★ = 最关键的那几条。
 */

const 脚本 = join(process.cwd(), 'scripts', 'check-source-budget.ts')

function runGate(args: string[] = [], cwd = process.cwd()): { code: number; out: string } {
  try {
    const out = execFileSync('node', [脚本, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string }
    return { code: e.status ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/** 合法账本骨架（红线 800，无巨石、无流水）——各用例只覆盖自己关心的那一处。 */
function 账本(over: Partial<BudgetLedger> = {}): BudgetLedger {
  return { redline: 800, files: {}, notes: [], ...over }
}

const 临时目录 = join(tmpdir(), 'daluo-budget')
const 待清: string[] = []
async function 造树(files: Record<string, string>): Promise<string> {
  await mkdir(临时目录, { recursive: true })
  const root = await mkdtemp(join(临时目录, 'run-'))
  待清.push(root)
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel)
    await mkdir(join(p, '..'), { recursive: true })
    await writeFile(p, text)
  }
  return root
}
/** 造 n 行文本（行数口径 = 物理行数，末行带换行）。 */
const 行 = (n: number): string => Array.from({ length: n }, (_, i) => `// ${i}`).join('\n') + '\n'
/** 够过扫描面下限（闸的下限是 100）的一小片源文件。 */
const 足量源文件 = (n = 120): Record<string, string> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`packages/core/src/f${i}.ts`, '// x\n']))

afterEach(async () => {
  while (待清.length > 0) await rm(待清.pop() as string, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

describe('闸：源码预算棘轮', () => {
  it('★ 当前树上干净：退出码 0（零误报是这条闸能进 check 的前提）', () => {
    const r = runGate()
    expect(r.code, '健康树必须绿（闸误报会挡住提交，比漏报更糟）').toBe(0)
    expect(r.out, '报出扫了几份、几个巨石（防「空集上的真命题」）').toMatch(/已扫 \d+ 个源文件/)
    expect(r.out).toMatch(/\d+ 个点名巨石/)
  })

  it('★ P1 新巨石：未登记文件超红线 ⇒ 违规，且点名文件与行数', () => {
    const { violations, tighten } = evaluateBudget(
      [
        { file: 'packages/core/src/a.ts', lines: 801 },
        { file: 'packages/core/src/b.ts', lines: 800 },
      ],
      账本(),
    )
    expect(violations).toHaveLength(1)
    expect(violations[0]?.kind).toBe('new-boulder')
    expect(violations[0]?.file).toBe('packages/core/src/a.ts')
    expect(violations[0]?.detail, '要指出超了多少').toContain('801')
    // 恰好等于红线**不**违规：边界是 `>` 不是 `>=`（b.ts 也是因此不报）
    expect(tighten, '没有登记条目 ⇒ 无可收紧').toEqual([])
  })

  it('★ P2 超 ceiling：登记文件超出自己的 ceiling ⇒ 违规；恰好等于 ⇒ 不违规', () => {
    const 巨大 = 'packages/server/src/server.ts'
    const 超了 = evaluateBudget([{ file: 巨大, lines: 4122 }], 账本({ files: { [巨大]: 4121 } }))
    expect(超了.violations).toHaveLength(1)
    expect(超了.violations[0]?.kind).toBe('over-ceiling')
    expect(超了.violations[0]?.detail).toContain('4121')

    const 正好 = evaluateBudget([{ file: 巨大, lines: 4121 }], 账本({ files: { [巨大]: 4121 } }))
    expect(正好.violations, '恰好等于 ceiling ⇒ 通过（棘轮卡的是「长过上次」）').toEqual([])
  })

  it('P4 可收紧不是违规：低于 ceiling 只产生提示', () => {
    const f = 'packages/core/src/agent/runner.ts'
    const r = evaluateBudget([{ file: f, lines: 1200 }], 账本({ files: { [f]: 1230 } }))
    expect(r.violations).toEqual([])
    expect(r.tighten.map((e) => e.file)).toEqual([f])
  })

  it('★ P3 静默上调：ceiling 变高而无 note ⇒ 违规；note 必须**与本次上调对得上**', () => {
    const f = 'packages/server/src/server.ts'
    const 前 = 账本({ files: { [f]: 4121 } })
    const 后 = 账本({ files: { [f]: 5000 } })

    const 无声 = evaluateRatchet(后, 前)
    expect(无声).toHaveLength(1)
    expect(无声[0]?.kind).toBe('silent-raise')
    expect(无声[0]?.detail, '要指出放宽了多少').toContain('4121')

    const 留痕 = evaluateRatchet(
      账本({ files: { [f]: 5000 }, notes: [{ date: '2026-10-09', file: f, from: 4121, to: 5000, reason: '一次大迁移中途' }] }),
      前,
    )
    expect(留痕, 'note 是唯一的放行凭证').toEqual([])

    // **对不上不算**：同一文件但 `to` 不是这次的值的 note，不是本次上调的凭证（否则随便留一条就永久放行）
    const 对不上 = evaluateRatchet(
      账本({ files: { [f]: 5000 }, notes: [{ date: '2026-10-09', file: f, from: 4121, to: 4300 }] }),
      前,
    )
    expect(对不上, 'note 的 to 与本次 ceiling 对不上 ⇒ 仍算静默上调').toHaveLength(1)

    // 新登记一个巨石（相对上一版是「从无到有」）同样要留痕
    expect(evaluateRatchet(账本({ files: { 'packages/core/src/新.ts': 900 } }), 前)).toHaveLength(1)

    // 红线本身也受同一条纪律管（它不是「可以随手调松的旋钮」）
    expect(evaluateRatchet(账本({ redline: 1200 }), 账本()).some((v) => v.kind === 'silent-raise')).toBe(true)
    expect(
      evaluateRatchet(账本({ redline: 1200, notes: [{ date: '2026-10-09', file: '(redline)', from: 800, to: 1200 }] }), 账本()),
    ).toEqual([])

    // 首次引入账本（无上一版）⇒ 跳过，不凭空报错
    expect(evaluateRatchet(后, undefined)).toEqual([])
  })

  it('受检面：vendor fork 与 test/ 不进面', async () => {
    const root = await 造树({
      'packages/cordis/src/big.ts': 行(900),
      'packages/cosmokit/src/big.ts': 行(900),
      'packages/core/src/keep.ts': 行(10),
      'packages/core/src/test/helper.ts': 行(900),
      'packages/core/src/node_modules/dep.ts': 行(900),
      'packages/core/src/dist/built.js': 行(900),
      'scripts/tool.ts': 行(10),
    })
    const 根 = scanRoots(root)
    expect(根.some((r) => r.includes('cordis')), 'vendor fork 不在面内').toBe(false)
    expect(根.some((r) => r.includes('cosmokit'))).toBe(false)
    const 面 = collectSources(根).map((f) => f.slice(root.length + 1).replace(/\\/g, '/')).sort()
    expect(面).toEqual(['packages/core/src/keep.ts', 'scripts/tool.ts'])
  })

  /**
   * ★ 受检后缀含 `.tsx` / `.css`（2026-11-10 扩面）。
   *
   * 为什么这条必须有：闸的受检面 2026-10-09 写死成 `.ts`/`.js`（那时前端还是单页 `page.js`）。
   * P6 迁 React/Vite 之后前端体量全在 `.tsx`/`.css` 上，而**没有任何东西会提醒你受检面漏了后缀**——
   * 实测 `packages/web/src/styles/app.css` 2052 行（红线 800）连扫都没被扫到，闸一直报绿。
   * 判据落在纯函数上，是为了让「收集面」和「判定」两件事各自可测。
   */
  it('★ 受检后缀含 .tsx / .css；.d.ts 仍排除', async () => {
    const root = await 造树({
      'packages/web/src/App.tsx': 行(10),
      'packages/web/src/styles/app.css': 行(10),
      'packages/web/src/types.d.ts': 行(10),
      'packages/core/src/keep.ts': 行(10),
    })
    const 面 = collectSources(scanRoots(root)).map((f) => f.slice(root.length + 1).replace(/\\/g, '/')).sort()
    expect(面).toEqual([
      'packages/core/src/keep.ts',
      'packages/web/src/App.tsx',
      'packages/web/src/styles/app.css',
    ])
  })

  /**
   * ★ 端到端：`.css` 超红线 ⇒ 闸真红。
   *
   * 上面那条只证明「收集到了」。这条证明「收集到的文件真的进了判定」——两条缺一不可：
   * 只改收集函数而忘了接线，纯函数判据会绿着骗人（本仓最忌讳的假绿形态）。
   */
  it('★ .css 超红线 ⇒ 闸红并点名（不是只改了收集函数）', async () => {
    const root = await 造树({
      ...足量源文件(),
      'scripts/source-budget.json': `${JSON.stringify(账本(), null, 2)}\n`,
      'packages/web/src/styles/app.css': 行(900),
    })
    const r = runGate([], root)
    expect(r.code).toBe(1)
    expect(r.out).toContain('styles/app.css')
    expect(r.out).toContain('new-boulder')
  })

  it('★ 扫描面塌陷 ⇒ exit 2（不是「检查通过」）', async () => {
    const 稀疏 = await 造树({ 'packages/core/src/only.ts': '// x\n', 'scripts/source-budget.json': '{"redline":800,"files":{},"notes":[]}\n' })
    const r = runGate([], 稀疏)
    expect(r.code, '空集上的「无违规」是真命题，必须当闸门失效').toBe(2)
    expect(r.out).toContain('闸门失效')
  })

  it('★ P3 的接线真跑过：真 git fixture 仓，旧账本已提交 ⇒ 静默上调红、留痕后绿', async () => {
    const root = await 造树({
      ...足量源文件(),
      'scripts/source-budget.json': `${JSON.stringify({ redline: 5, files: { 'packages/core/src/f0.ts': 1 }, notes: [] }, null, 2)}\n`,
    })
    const git = (args: string[]): void => {
      execFileSync('git', ['-c', 'core.hooksPath=', '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    }
    git(['init', '-q'])
    git(['add', '-A'])
    git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'init'])

    const 基线 = runGate([], root)
    expect(基线.code, 'fixture 的初始账本与工作树一致 ⇒ 应当绿').toBe(0)

    // 上调 ceiling 而不留痕 ⇒ 棘轮必须拦住（这条同时证明闸真的读了 HEAD 那一版账本）
    const 文件 = join(root, 'scripts', 'source-budget.json')
    await writeFile(文件, `${JSON.stringify({ redline: 5, files: { 'packages/core/src/f0.ts': 9 }, notes: [] }, null, 2)}\n`)
    const 静默 = runGate([], root)
    expect(静默.code, '放宽而不留痕 ⇒ 必须红').toBe(1)
    expect(静默.out).toContain('silent-raise')

    // 补上对应 note ⇒ 同一次上调变成合法
    await writeFile(
      文件,
      `${JSON.stringify({ redline: 5, files: { 'packages/core/src/f0.ts': 9 }, notes: [{ date: '2026-10-09', file: 'packages/core/src/f0.ts', from: 1, to: 9, reason: 'fixture' }] }, null, 2)}\n`,
    )
    expect(runGate([], root).code, '留了痕 ⇒ 通过').toBe(0)
  }, 60_000)

  it('★ 内建自检不是空话：注入坏判定 ⇒ 必须报 ok:false', () => {
    expect(selfTest().ok, '真判定下自检应当通过').toBe(true)
    const 坏 = selfTest(() => ({ violations: [], tighten: [] }))
    expect(坏.ok, '判定失效时自检必须能报出来（否则闸里那句 exit 2 永远不触发）').toBe(false)
    expect(坏.reason, '要给出原因，不能只给一个 false').toBeTruthy()
  })

  it('行数口径：末行没有换行也算一行（少写一个 \\n 不能少算）', () => {
    const 样本 = evaluateBudget([{ file: 'x.ts', lines: 10_000 }], 账本())
    expect(样本.violations.length, '内建自检的前提：超线样本必须被判违规').toBeGreaterThan(0)
    expect(countLines('a\nb\nc\n')).toBe(3)
    expect(countLines('a\nb\nc')).toBe(3)
    expect(countLines('')).toBe(0)
  })

  it('--tighten 的纯逻辑：只降已有条目、绝不新增（否则就是新巨石的合法化口子）', () => {
    const 已登记 = 'packages/core/src/agent/runner.ts'
    const r = tightenLedger(
      账本({ files: { [已登记]: 1230 } }),
      [
        { file: 已登记, lines: 1200 },
        { file: 'packages/core/src/新巨石.ts', lines: 5000 },
      ],
      '2026-10-09',
    )
    expect(r.files[已登记]).toBe(1200)
    expect(r.files['packages/core/src/新巨石.ts'], '新巨石不许靠 --tighten 入账').toBeUndefined()
    expect(Object.keys(r.files)).toEqual([已登记])
    expect(r.notes, '下调要留痕').toEqual([{ date: '2026-10-09', file: 已登记, from: 1230, to: 1200 }])
    // 变高的一律忽略（只降不升）
    expect(tightenLedger(账本({ files: { [已登记]: 1200 } }), [{ file: 已登记, lines: 1300 }]).files[已登记]).toBe(1200)
  })
})

describe('G10-40：豁免的到期日（豁免不可无声永续）', () => {
  const 账本 = (notes: BudgetLedger['notes']): BudgetLedger => ({ redline: 800, files: {}, notes })
  const 现在 = new Date('2026-06-01T00:00:00Z')

  it('★ 过期 ⇒ 判违规（回去复核：续期并说明为什么还成立，或把 ceiling 调回实测值）', () => {
    const r = expiredNotes(账本([{ date: '2026-01-01', file: 'a.ts', from: 100, to: 120, expires: '2026-05-31' }]), 现在)
    expect(r).toHaveLength(1)
    expect(r[0]!.kind).toBe('expired-note')
    expect(r[0]!.detail).toContain('2026-05-31')
    expect(r[0]!.detail).toContain('续期')
  })

  it('未到期 / 没写 expires ⇒ 都不报（历史留痕本来就该长期保留）', () => {
    expect(expiredNotes(账本([{ date: '2026-01-01', file: 'a.ts', from: 1, to: 2, expires: '2026-06-02' }]), 现在)).toEqual([])
    expect(expiredNotes(账本([{ date: '2026-01-01', file: 'a.ts', from: 1, to: 2 }]), 现在)).toEqual([])
  })

  it('★ 日期读不出来**也算违规**（写成 2026/05/31 就没法自动判，等于没写）', () => {
    const r = expiredNotes(账本([{ date: '2026-01-01', file: 'a.ts', from: 1, to: 2, expires: '2026/05/31' }]), 现在)
    expect(r).toHaveLength(1)
    expect(r[0]!.detail).toContain('YYYY-MM-DD')
  })
})
