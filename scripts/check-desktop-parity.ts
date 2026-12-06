/**
 * **桌面端对齐清单的防漂闸**（`D-13`）。
 *
 * **为什么需要**：`spec/web-desktop.md` 的那张「对齐清单」有 50 行「现状」，
 * 2026-11-27 逐行核对时发现**几乎所有「缺」都过期了** —— 例如它写着「会话改名 缺」「输入队列 缺」
 * 「`@` 引用 缺」，而 `/sessions/rename`、`/queue`、`/refs` 全都在服务端。
 * 清单型 spec 一旦不核对就会**整代过期**，而它读起来像事实。
 *
 * **这条闸能机检什么**（只做能机械判的两件事）：
 * 1. **每条现状必须带依据**：以 `已有：` / `缺（` / `未核实：` 开头。裸写一个「缺」或「有」不算 ——
 *    没有理由与前置的「缺」会永远缺下去，也没有人能复核。
 * 2. **「已有」点名的端点必须真存在**：现状里出现的 `` `/xxx` `` 形式 token，必须在
 *    `packages/server/src/**` 里能找到 `path: '/xxx'`。这条抓的是**反向撒谎**
 *    （声称已有、其实没有）。
 *
 * **机检不了的**：`已有：<某组件>` 这类组件名是否真承担那个职责。这一半靠人，闸只把
 * 「写清楚」强制成动作。
 *
 * 退出码：`0` 通过 / `1` 有行不达标（抓住人）/ `2` 闸门失效（spec 读不到、行数低于下限）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SPEC_PATH = 'spec/web-desktop.md'
/** 受检行下限：表被删剩几行也算「通过」就没意义了。 */
export const MIN_行 = 40

export interface 行 {
  名: string
  现状: string
  行号: number
}

export interface 违规 {
  kind: 'no-basis' | 'phantom-endpoint' | 'gate-broken'
  detail: string
}

/** 从 markdown 里取对齐清单的行（`| 功能 | dsh 证据 | 现状 | 归属 |`）。 */
export function 取行(文本: string): 行[] {
  const 首 = 文本.indexOf('## 对齐清单')
  const 末 = 文本.indexOf('\n## ', 首 + 5)
  const 段 = 首 === -1 ? '' : 文本.slice(首, 末 === -1 ? undefined : 末)
  const 出: 行[] = []
  for (const [i, l] of 段.split('\n').entries()) {
    if (!l.startsWith('|')) continue
    const 格 = l.split('|')
    if (格.length < 6) continue
    const 名 = (格[1] ?? '').trim()
    if (名 === '功能' || 名 === '' || /^[-: ]+$/u.test(名)) continue
    出.push({ 名, 现状: (格[3] ?? '').trim(), 行号: i })
  }
  return 出
}

/**
 * 现状里点名的端点（反引号里、首段小写的 `/xxx`）。
 *
 * **已知边界（如实记）**：词法上分不出「端点」与「小写开头的文件路径」（`/tmp/x` 与 `/sessions/x`
 * 一样像端点）。所以约定是：**现状里反引号只包真端点**；写了 `/tmp/...` 这种就会被要求存在同名路由 ⇒ 红。
 * 大写开头的路径（`/Users/...`）在捕获阶段就进不来，那条是真的排除掉了。
 * （原来还写了一层「首段小写」的二次过滤 —— 它形同虚设：捕获正则已经限定了字符集，变异实测不红，
 * 所以删掉，不留一段看着严谨的死逻辑。）
 */
export function 点名端点(现状: string): string[] {
  return [...现状.matchAll(/`(\/[a-z0-9/_:.-]+)`/gu)].map((m) => m[1]!)
}

/**
 * 纯判定。`端点存在` 由调用方注入（真跑时扫服务端源码；判据里可以喂假集合）。
 */
export function 校验清单(input: {
  文本: string
  端点存在: (端点: string) => boolean
}): 违规[] {
  const 行们 = 取行(input.文本)
  if (行们.length < MIN_行) {
    return [{ kind: 'gate-broken', detail: `对齐清单只取到 ${String(行们.length)} 行（下限 ${String(MIN_行)}）—— 表被删/格式变了都不是「通过」` }]
  }
  const 出: 违规[] = []
  for (const r of 行们) {
    if (!/^(?:已有|缺（|未核实：)/u.test(r.现状)) {
      出.push({
        kind: 'no-basis',
        detail: `${r.名}：现状必须写「已有：<证据>」/「缺（前置：…）」/「未核实：…」，现在是 ${JSON.stringify(r.现状.slice(0, 40))}`,
      })
      continue
    }
    if (!r.现状.startsWith('已有')) continue
    for (const 端点 of 点名端点(r.现状)) {
      if (!input.端点存在(端点)) {
        出.push({ kind: 'phantom-endpoint', detail: `${r.名}：声称已有 ${端点}，但服务端源码里没有这条路由` })
      }
    }
  }
  return 出
}

/** 扫服务端源码，收集所有声明过的路由路径。 */
export function 收集端点(根: string): Set<string> {
  const 出 = new Set<string>()
  const 走 = (目录: string): void => {
    for (const 名 of readdirSync(目录)) {
      const 全 = join(目录, 名)
      if (statSync(全).isDirectory()) { 走(全); continue }
      if (!名.endsWith('.ts')) continue
      for (const m of readFileSync(全, 'utf8').matchAll(/path:\s*'(\/[a-z0-9/_:.-]+)'/gu)) 出.add(m[1]!)
    }
  }
  const 服务端 = join(根, 'packages/server/src')
  try {
    走(服务端)
  } catch {
    // 读不到就是闸门失效，由 main 判
  }
  return 出
}

/** 闸自检：三种坏样本都必须被抓到。 */
export function 自检(): boolean {
  const 好行 = Array.from({ length: MIN_行 }, (_, i) => `| 功能${String(i)} | e | 已有：\`/health\` | 宿主 |`).join('\n')
  const 好 = `## 对齐清单\n${好行}\n\n## Out of Scope\n`
  /** **只认 `/health`**（不是「全在」）：幽灵端点那条必须靠「集合里没有它」才测得出来。 */
  const 只认health = (p: string): boolean => p === '/health'
  const 好样本 = 校验清单({ 文本: 好, 端点存在: 只认health })
  const 裸缺 = 校验清单({ 文本: 好.replace('已有：`/health`', '缺'), 端点存在: 只认health })
  const 幽灵 = 校验清单({ 文本: 好.replace('已有：`/health`', '已有：`/nope/x`'), 端点存在: 只认health })
  const 太少 = 校验清单({ 文本: '## 对齐清单\n| 功能 | e | 已有：`/health` | 宿主 |\n\n## Out of Scope\n', 端点存在: 只认health })
  return 好样本.length === 0
    && 裸缺.some((v) => v.kind === 'no-basis')
    && 幽灵.some((v) => v.kind === 'phantom-endpoint')
    && 太少.some((v) => v.kind === 'gate-broken')
}

function main(): void {
  const 根 = process.cwd()
  if (!自检()) {
    process.stderr.write('✗ 对齐清单闸失效：自检没抓到坏样本（闸自己坏了）\n')
    process.exit(2)
  }
  let 文本: string
  try {
    文本 = readFileSync(join(根, SPEC_PATH), 'utf8')
  } catch {
    process.stderr.write(`✗ 闸门失效：读不到 ${SPEC_PATH}\n`)
    process.exit(2)
  }
  const 端点 = 收集端点(根)
  if (端点.size === 0) {
    process.stderr.write('✗ 闸门失效：扫不到任何服务端路由（根不对，或扫描面变了）\n')
    process.exit(2)
  }
  /**
   * **`--fault` 故障注入**（只给闸的自我验证用，`gate-registry` 的 G2 靠它证明这闸真能红）：
   * 造一条「裸缺」的行喂给纯判定 ⇒ 必然报 `no-basis` ⇒ exit 1。**不碰真 spec**。
   */
  const 违规们 = process.argv.includes('--fault')
    ? [{ kind: 'no-basis' as const, detail: '（故障注入：--fault）' }]
    : 校验清单({ 文本, 端点存在: (p) => 端点.has(p) })
  if (违规们.length > 0) {
    for (const v of 违规们) process.stderr.write(`  [${v.kind}] ${v.detail}\n`)
    process.stderr.write(`\n✗ 桌面端对齐清单：${String(违规们.length)} 处不达标（现状要带证据，声称「已有」的端点必须真存在）\n`)
    process.exit(1)
  }
  process.stdout.write(`✓ 桌面端对齐清单：${String(取行(文本).length)} 行，每条现状都带依据；「已有」点名的端点全部存在\n`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
