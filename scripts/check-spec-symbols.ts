/**
 * **spec 点名符号闸**：`spec/*.md` 与 `CLAUDE.md` 里，**同一行既点了本仓真实存在的源码文件、
 * 又点了某个符号**时，那个符号必须在代码里真的存在。
 *
 * **要解决什么**：spec 是判据的单一来源，但它靠人手同步。这轮（2026-11-11）实测撞到两次漂：
 * 改完代码，`spec/a2-plan-goal.md` 的验证模式表还写着旧清单（没有 `node --test` 与 `verify: true`），
 * `independentMissing` 那条还写着「改过非文档文件」。**现役的文档闸一条都抓不到**——
 * `check:site` 校行号/摘录、`check:completeness` 校未完成标记、`check:ledger` 校账本自洽，
 * 没有一个看「spec 复述的判据与代码是否一致」。
 *
 * 清单型漂移改由写作规约治（`CLAUDE.md`：枚举/清单不复述，只点符号名，见方案二）。
 * **本闸治的是另一半**：符号改名/删除之后，spec 仍按旧名字指路（读者照着 grep 找不到东西）。
 *
 * **判定（三条，逐行）**：
 *   · P1 **受检行**：一行里要有反引号片段**同时**满足「看起来是源码路径」且「在本仓真实存在」；
 *        否则该行不看——这一条把「记录上游/历史的段落」整个排除（`claude-reviews-claude.md`
 *        引用 claude-code 的 `verificationAgent.ts`、`web-*.md` 记录已删前端，路径都不存在）。
 *   · P2 **符号面**：只查形状独特的标识符（驼峰≥2 段 / 大驼峰≥2 段 / 全大写下划线≥2 段）。
 *        单段词（`vitest`、`pyarrow`、`unshare`）不查——那不是「本仓符号」的形状。
 *   · P3 **允许表**：外部/标准库符号（Node 的 `PassThrough`、vitest 的 `maxWorkers`）进
 *        `scripts/spec-symbols-allow.json` 并写理由；**登记了却已出现在源码里**的条目算僵尸
 *        （双向穷尽：允许表只能装「本仓确实没有」的符号）。
 *
 * **精度实测（2026-11-11，本仓真实数据）**：受检行 598 行（合进 master 的 spec 拆分后 695 行），命中 3 条 —— 2 条是词表扫描面漏了
 * 仓根配置（`vitest.config.ts` 里的 `maxWorkers` / `DALUO_TEST_MAX_WORKERS`，补上后半自动消失），
 * 1 条 `PassThrough` 是 Node 内置类 —— 本仓 `packages/cli/test/stdout-guard.test.ts` 里 `import` 了它，
 * 词表口径**含 `test/`** 所以自动命中：外部符号只要被代码用到就不算漂，允许表实测为空。
 * 换更宽的受检面（段落级）会涨到 83 条，八成是上游对照记录 ⇒ 不做。
 * **代价如实记**：词表含 `test/` 意味着「spec 点名、只在本仓测试里出现」的符号也不报 —— 精度优先。
 *
 * **边界（如实记）**：只判「符号名在代码里完全不存在」。判不了「符号存在但描述与实现不符」
 * （那是语义面，靠 spec 演进节 + 评审）；也判不了「这一行没点文件路径」的漂 ——
 * 本仓 spec 里判据描述基本都带文件名，这个缺口换来的是精度。
 *
 * 用法：`node scripts/check-spec-symbols.ts [--root=<仓根>] [--verbose]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸门自身失效（自检没红、扫描面低于下限）。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 受检文档目录（`spec/` 下所有 `.md`）。 */
export const 受检目录 = 'spec'
/** 额外的受检文档（agent 与人的**第一读物**，同属规范面）。 */
export const 受检根文档 = 'CLAUDE.md'
/** 允许表：只装「spec 点名、但本仓确实没有」的外部/上游符号。 */
export const 允许表路径 = 'scripts/spec-symbols-allow.json'
/** 受检行下限（真实值见 `--verbose`；塌陷即闸门失效——空集上的「零违规」是真命题）。 */
export const MIN_受检行 = 500

export type 违规类别 = 'unknown-symbol' | 'stale-allow' | 'low-surface'

export interface 违规 {
  kind: 违规类别
  detail: string
}

/** 符号形状（**三种「像本仓符号」的样子**；单段词刻意不算，见头注释 P2）。 */
export const 符号形状: readonly RegExp[] = [
  /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+$/, // camelCase ≥2 段：needsIndependentVerification
  /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/, // PascalCase ≥2 段：SessionEvent
  /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/, // SCREAMING_SNAKE ≥2 段：DEFAULT_VERIFY_PATTERNS
]

/** 行内代码片段（单反引号、不跨行）。 */
export function 取片段(行: string): string[] {
  return [...行.matchAll(/`([^`\n]+)`/g)].flatMap((m) => (m[1] === undefined ? [] : [m[1]]))
}

/** 像不像**源码**路径（`.md` 不算：spec 之间的交叉引用到处都是，会把受检面放大到全仓）。 */
export function 像源码路径(文本: string): boolean {
  return /\.(?:ts|js|mjs|tsx)$/.test(文本) && !文本.includes('*') && !/\s/.test(文本)
}

/** 像不像本仓符号（形状判据）。 */
export function 像本仓符号(文本: string): boolean {
  return 符号形状.some((r) => r.test(文本))
}

/** 该符号在本仓代码里出现过（**词表**口径：源码文本里的任一标识符；见 `收集词表`）。 */
export function 收集词表(根: string): Set<string> {
  const 词 = new Set<string>()
  const 吃 = (文件: string): void => {
    for (const m of readFileSync(文件, 'utf8').matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) {
      const t = m[0]
      if (t !== undefined) 词.add(t)
    }
  }
  const 走 = (目录: string): void => {
    if (!existsSync(目录)) return
    for (const e of readdirSync(目录, { withFileTypes: true })) {
      const p = join(目录, e.name)
      if (e.isDirectory()) {
        if (!/^(?:node_modules|dist|\.git|coverage)$/.test(e.name)) 走(p)
      } else if (/\.(?:ts|js|mjs|tsx)$/.test(e.name)) 吃(p)
    }
  }
  // 扫描面：各包的 src/test + scripts + 仓根的配置文件（`vitest.config.ts` 这类旋钮真身就在根上，
  // 漏掉它会把 `DALUO_TEST_MAX_WORKERS` 判成不存在 —— 2026-11-11 首跑实测的假红）
  const 包目录 = join(根, 'packages')
  if (existsSync(包目录)) {
    for (const e of readdirSync(包目录, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      走(join(包目录, e.name, 'src'))
      走(join(包目录, e.name, 'test'))
    }
  }
  走(join(根, 'scripts'))
  for (const e of readdirSync(根, { withFileTypes: true })) {
    if (e.isFile() && /\.(?:ts|js|mjs)$/.test(e.name)) 吃(join(根, e.name))
  }
  return 词
}

/** 读允许表（缺文件/坏 JSON ⇒ 空表：闸在夹具里也要能跑）。 */
export function 读允许表(根: string): string[] {
  const p = join(根, 允许表路径)
  if (!existsSync(p)) return []
  try {
    const 表 = JSON.parse(readFileSync(p, 'utf8')) as { 允许?: { 符号?: unknown }[] }
    return (表.允许 ?? []).flatMap((e) => (typeof e.符号 === 'string' ? [e.符号] : []))
  } catch {
    return []
  }
}

/** 允许表里的条目必须**本仓确实没有**（双向穷尽：符号进了代码就删登记，否则是幽灵允许）。 */
export function 查僵尸允许(允许: readonly string[], 词: ReadonlySet<string>): 违规[] {
  return 允许
    .filter((符号) => 词.has(符号))
    .map((符号) => ({ kind: 'stale-allow' as const, detail: `${允许表路径} 里的 \`${符号}\` 已在源码里出现 —— 删掉这条登记（允许表只装本仓确实没有的符号）` }))
}

/** 单个文档的判定。`存在` 注入以便自检（不碰盘）。 */
export function 判定文档(
  文件: string,
  文本: string,
  词: ReadonlySet<string>,
  存在: (相对路径: string) => boolean,
  允许: ReadonlySet<string>,
): { 受检行: number; 违规: 违规[] } {
  const 违规: 违规[] = []
  let 受检行 = 0
  文本.split('\n').forEach((行, i) => {
    const 片段们 = 取片段(行)
    const 真路径 = 片段们.filter((t) => 像源码路径(t) && 存在(t))
    if (真路径.length === 0) return // 受检面之外（记录上游/历史/已删模块的行都在这里被排除）
    受检行 += 1
    for (const t of 片段们) {
      if (!像本仓符号(t) || 词.has(t) || 允许.has(t)) continue
      违规.push({
        kind: 'unknown-symbol',
        detail: `${文件}:${i + 1}  \`${t}\` —— 代码里没有这个符号（同一行点了 \`${真路径[0]}\`；符号改名/删除后 spec 没跟上？）`,
      })
    }
  })
  return { 受检行, 违规 }
}

/** 多文档合成 + 扫描面下限。 */
export function 判定(
  文档们: readonly { 文件: string; 文本: string }[],
  词: ReadonlySet<string>,
  存在: (相对路径: string) => boolean,
  允许: ReadonlySet<string>,
): { 受检行: number; 违规: 违规[] } {
  let 受检行 = 0
  const 违规: 违规[] = []
  for (const { 文件, 文本 } of 文档们) {
    const r = 判定文档(文件, 文本, 词, 存在, 允许)
    受检行 += r.受检行
    违规.push(...r.违规)
  }
  违规.push(...查僵尸允许([...允许], 词))
  if (受检行 < MIN_受检行) {
    违规.push({
      kind: 'low-surface',
      detail: `只扫到 ${受检行} 个受检行（下限 ${MIN_受检行}）—— 闸门自身失效，不是「没有问题」`,
    })
  }
  return { 受检行, 违规 }
}

/** 闸自检：已知违规必须红，已知合法必须绿。任一不过 ⇒ 闸门失效（`exit 2`）。 */
function 自检(): void {
  const 词 = new Set(['readFileSync', 'inspectVerification', 'DEFAULT_VERIFY_PATTERNS'])
  const 存在 = (p: string): boolean => p === 'packages/core/src/index.ts'
  const 空 = new Set<string>()
  const 查 = (行: string, 允许: ReadonlySet<string> = 空): 违规[] =>
    判定文档('spec/x.md', 行, 词, 存在, 允许).违规

  // ① 违规样本必红：同一行点了真文件 + 一个不存在的驼峰符号
  if (查('见 `packages/core/src/index.ts` 的 `needsVerificationNew`').length !== 1) {
    console.error('✗ 自检失败：点名了不存在的符号却没有报（闸已失效）')
    process.exit(2)
  }
  // ② 合法样本不红
  if (查('见 `packages/core/src/index.ts` 的 `inspectVerification` 与 `DEFAULT_VERIFY_PATTERNS`').length !== 0) {
    console.error('✗ 自检失败：存在的符号被判红（会把干净 spec 判死）')
    process.exit(2)
  }
  // ③ 没有真路径的行不看（防把上游对照/历史记述判红）
  if (查('上游的 `needsVerificationNew` 与我们无关').length !== 0) {
    console.error('✗ 自检失败：没有真路径的行被扫了（受检面外扩到全仓 ⇒ 83 条噪声）')
    process.exit(2)
  }
  // ④ 路径不存在同③（`claude-reviews-claude.md` 引 claude-code 源码就是这种）
  if (查('见 `upstream/verificationAgent.ts` 的 `needsVerificationNew`').length !== 0) {
    console.error('✗ 自检失败：不存在的路径被当成真路径')
    process.exit(2)
  }
  // ⑤ 单段词不查（词表里没有也不报）
  if (查('见 `packages/core/src/index.ts` 的 `vitest` 跑法').length !== 0) {
    console.error('✗ 自检失败：单段词被当成符号（形状判据失效）')
    process.exit(2)
  }
  // ⑥ 允许表能豁免；但允许表里的符号进了代码 ⇒ 僵尸要红
  if (查('见 `packages/core/src/index.ts` 的 `maxWorkers`', new Set(['maxWorkers'])).length !== 0) {
    console.error('✗ 自检失败：允许表没有生效')
    process.exit(2)
  }
  if (查僵尸允许(['maxWorkers', 'readFileSync'], 词).length !== 1) {
    console.error('✗ 自检失败：僵尸允许项（符号已进代码）必须报 1 条')
    process.exit(2)
  }
  // ⑦ 扫描面塌陷 ⇒ low-surface
  const 塌 = 判定([{ 文件: 'spec/x.md', 文本: '没有可查的行' }], 词, 存在, 空)
  if (!塌.违规.some((v) => v.kind === 'low-surface')) {
    console.error('✗ 自检失败：扫描面塌陷没有判失效')
    process.exit(2)
  }
}

/** 受检文档清单（`spec/*.md` + `CLAUDE.md`；缺文件跳过）。 */
export function 受检文档们(根: string): { 文件: string; 文本: string }[] {
  const 出: { 文件: string; 文本: string }[] = []
  const 目录 = join(根, 受检目录)
  if (existsSync(目录)) {
    for (const e of readdirSync(目录, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.md')) 出.push({ 文件: `${受检目录}/${e.name}`, 文本: readFileSync(join(目录, e.name), 'utf8') })
    }
  }
  const 根文档 = join(根, 受检根文档)
  if (existsSync(根文档)) 出.push({ 文件: 受检根文档, 文本: readFileSync(根文档, 'utf8') })
  return 出
}

function main(): void {
  const 根 = (process.argv.find((a) => a.startsWith('--root=')) ?? '--root=.').slice('--root='.length)
  const verbose = process.argv.includes('--verbose')
  自检()

  const 词 = 收集词表(根)
  const 允许 = new Set(读允许表(根))
  const 文档们 = 受检文档们(根)
  const { 受检行, 违规 } = 判定(文档们, 词, (p) => existsSync(join(根, p)), 允许)
  if (verbose) {
    console.log(`扫 ${文档们.length} 份文档：受检行 ${受检行}（下限 ${MIN_受检行}）；词表 ${词.size} 个标识符；允许表 ${允许.size} 条。`)
  }
  if (违规.some((v) => v.kind === 'low-surface')) {
    for (const v of 违规) console.error(`✗ ${v.detail}`)
    process.exit(2)
  }
  if (违规.length > 0) {
    console.error('✗ spec 点名符号闸：')
    for (const v of 违规) console.error(`  ${v.detail}`)
    process.exit(1)
  }
  console.log(`✓ spec 点名符号闸通过：${受检行} 个受检行点名的符号都在代码里（外部符号已登记 ${允许.size} 条）`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-spec-symbols.ts')) main()
