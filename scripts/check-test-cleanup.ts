/**
 * **测试清理闸**（`D-07b`）：会起子进程的测试，递归删目录必须带重试。
 *
 * **为什么需要**：`ENOTEMPTY` 是**一类**不是一个。会起 `daluo` 子进程的测试，子进程启动时往
 * `<cwd>/.daluo/` 建目录/写账本；而 `rm -r` 是「列目录 → 逐个删」，恰在那几毫秒里出现新条目就炸。
 * 实测在 `serve` / `session-setup` / `permission-mode` / `project-paths` 四个文件上先后刷红，
 * **全部与当时的改动无关、单跑恒绿** —— 这类红最耗人。
 *
 * **判据**（只看测试文件，且只对「同时出现起子进程与递归删」的文件较真）：
 * 该文件里**每一个** `rm(…, { recursive: true … })` 都必须带 `maxRetries`，
 * 或者改用 `test/support/cleanup.ts` 的 `清理` / `清理同步` / `清理们`。
 *
 * **为什么不查全部 420 个递归删文件**：不起子进程的测试不会在删的中途被写入，
 * 给它们也加限制只是噪音 —— 闸要拦的是真会撞的那一类。
 *
 * 退出码：`0` 通过 / `1` 有裸删（抓住人）/ `2` 闸门失效（扫不到测试文件、或受检面缩水）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { 去注释 } from '../packages/core/test/support/source-scan.ts'

/** 起子进程的标记（与 `ENOTEMPTY` 的成因绑定）。 */
export const 起进程标记 = /child_process|node-pty|\bspawn\(|execFile|startTui|startServeServer/u
/** 递归删的调用（`rm` / `rmSync` 都要）。 */
export const 递归删 = /rm(?:Sync)?\([^;]{0,120}?recursive:\s*true[^)]*\)/gu
/** 受检面下限。 */
export const MIN_危险文件 = 40

export interface 违规 {
  kind: 'no-retry' | 'gate-broken'
  detail: string
}

export interface 扫描结果 {
  危险文件: string[]
  裸删: { 文件: string; 调用: string }[]
}

/** 纯扫描（判据可直接喂假文件表）。 */
export function 扫描(读: (文件: string) => string | undefined, 文件们: readonly string[]): 扫描结果 {
  const 危险文件: string[] = []
  const 裸删: { 文件: string; 调用: string }[] = []
  for (const f of 文件们) {
    const 原文 = 读(f)
    if (原文 === undefined) continue
    /**
     * **扫代码，不扫散文**（实测教训）：第一版直接扫原文，于是**注释里解释这件事的那句话**
     * （`` `rm(...recursive: true...)` ``）被当成真的裸删，闸抓到了自己。
     * 用仓库既有的 `去注释`（`test/support/source-scan.ts`）把注释与行内注释剥掉再判。
     */
    const 文 = 去注释(原文)
    if (起进程标记.test(文) === false) continue
    const 调用们 = [...文.matchAll(递归删)].map((m) => m[0])
    if (调用们.length === 0) continue
    危险文件.push(f)
    for (const 调用 of 调用们) {
      // 带 `maxRetries` 就算过；用共享 helper 的文件根本不会匹配到 `recursive:` ⇒ 天然通过
      if (!/maxRetries/u.test(调用)) 裸删.push({ 文件: f, 调用: 调用.replace(/\s+/gu, ' ').slice(0, 80) })
    }
  }
  return { 危险文件, 裸删 }
}

export function 校验(读: (文件: string) => string | undefined, 文件们: readonly string[]): 违规[] {
  const { 危险文件, 裸删 } = 扫描(读, 文件们)
  const 出: 违规[] = []
  if (危险文件.length < MIN_危险文件) {
    出.push({ kind: 'gate-broken', detail: `只扫到 ${String(危险文件.length)} 个「起进程+递归删」的测试（下限 ${String(MIN_危险文件)}）—— 受检面缩水不是通过` })
  }
  for (const v of 裸删) {
    出.push({ kind: 'no-retry', detail: `${v.文件}：\`${v.调用}\` 没带 maxRetries —— 起子进程时删目录会撞 ENOTEMPTY（改用 test/support/cleanup.ts 的 \`清理\`，或加 maxRetries）` })
  }
  return 出
}

/** 闸自检：裸删必须被抓到，带重试与用 helper 的都要放过。 */
export function 自检(): boolean {
  const 文件们 = Array.from({ length: MIN_危险文件 }, (_, i) => `t${String(i)}.ts`)
  const 好 = (): string => "import { spawn } from 'node:child_process'\nawait rm(d, { recursive: true, force: true, maxRetries: 8 })\n"
  const 裸 = (): string => "import { spawn } from 'node:child_process'\nawait rm(d, { recursive: true, force: true })\n"
  const 用helper = (): string => "import { spawn } from 'node:child_process'\nimport { 清理 } from '../support/cleanup.ts'\nawait 清理(d)\n"
  /**
   * `用helper` 那批文件里**没有**递归删调用（helper 内部才删）⇒ 危险文件数是 0 ⇒ 会触发「受检面缩水」。
   * 所以那一条只断言「没有 `no-retry`」（它要验的是「用 helper 不会被误判」），不看下限。
   */
  const 好样本 = 校验(好, 文件们)
  const 裸样本 = 校验(裸, 文件们)
  const helper样本 = 校验(用helper, 文件们)
  const 太少 = 校验(好, 文件们.slice(0, 5))
  return 好样本.length === 0
    && helper样本.every((v) => v.kind !== 'no-retry')
    && 裸样本.some((v) => v.kind === 'no-retry')
    && 太少.some((v) => v.kind === 'gate-broken')
}

function 收集测试文件(根: string): string[] {
  const 出: string[] = []
  const 走 = (目录: string): void => {
    for (const 名 of readdirSync(目录)) {
      const 全 = join(目录, 名)
      if (statSync(全).isDirectory()) { 走(全); continue }
      if (名.endsWith('.ts') || 名.endsWith('.tsx')) 出.push(relative(根, 全))
    }
  }
  const 包根 = join(根, 'packages')
  try {
    for (const 包 of readdirSync(包根)) {
      const t = join(包根, 包, 'test')
      try { if (statSync(t).isDirectory()) 走(t) } catch { /* 没有 test 目录的包跳过 */ }
    }
  } catch { /* 由 main 判闸门失效 */ }
  return 出
}

function main(): void {
  const 根 = process.cwd()
  if (!自检()) {
    process.stderr.write('✗ 测试清理闸失效：自检没抓到坏样本（闸自己坏了）\n')
    process.exit(2)
  }
  const 文件们 = 收集测试文件(根)
  if (文件们.length === 0) {
    process.stderr.write('✗ 闸门失效：一个测试文件都扫不到（不像是本仓根）\n')
    process.exit(2)
  }
  const 读 = (f: string): string | undefined => {
    try {
      return readFileSync(join(根, f), 'utf8')
    } catch {
      return undefined
    }
  }
  const 违规们 = process.argv.includes('--fault')
    ? [{ kind: 'no-retry' as const, detail: '（故障注入：--fault）' }]
    : 校验(读, 文件们)
  if (违规们.length > 0) {
    for (const v of 违规们.slice(0, 12)) process.stderr.write(`  [${v.kind}] ${v.detail}\n`)
    if (违规们.length > 12) process.stderr.write(`  …还有 ${String(违规们.length - 12)} 处\n`)
    process.stderr.write(`\n✗ 测试清理闸：${String(违规们.length)} 处问题\n`)
    process.exit(1)
  }
  const { 危险文件 } = 扫描(读, 文件们)
  process.stdout.write(`✓ 测试清理闸通过：${String(文件们.length)} 个测试文件里，${String(危险文件.length)} 个「起进程+递归删」的全部带重试\n`)
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
