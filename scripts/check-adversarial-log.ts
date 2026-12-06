/**
 * **对抗审查台账闸**（`U-28`，`spec/adversarial-log.ts` 的判定 + 真跑 git）：
 * 自上个发布标签以来动过**必做面**的文件，必须在台账里被某条记录覆盖。
 *
 * **为什么它在 `check` 链里就算「加进 hook 了」**：`.husky/pre-commit` 只做一件事 —— `npm run check`。
 * 所以把它挂进 `check` 链，等于**每次提交都会拦**，不必另写 hook（少一个要维护的入口）。
 *
 * **退出码**：`0` 通过 / `1` 有必做面变更没被覆盖（抓住人）/ `2` 闸门失效（台账读不出、结构坏、条目少于下限）。
 *
 * `--print-uncovered`：只打印「哪些必做面文件还没被覆盖」，不做判定（给 `adversarial:prompt` 用）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MIN_条目, 台账路径, 在必做面, 被覆盖, 校验覆盖, 校验台账, type 台账 } from './adversarial-log.ts'

/** 上个发布标签（拿不到就退回空串 = 只看全部历史里最近的一段）。 */
export function 上个标签(跑: (args: string[]) => string = git): string {
  try {
    return 跑(['describe', '--tags', '--abbrev=0']).trim()
  } catch {
    return ''
  }
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' })
}

/** 自 `标签` 以来改过的文件（不含删除；重命名按新名）。 */
export function 变更文件(跑: (args: string[]) => string = git): string[] {
  const 标 = 上个标签(跑)
  const 范围 = 标 === '' ? ['HEAD'] : [`${标}..HEAD`]
  const 出 = 跑(['log', '--name-only', '--pretty=format:', ...范围, '--', 'packages/core/src', 'packages/cli/src'])
  return [...new Set(出.split('\n').map((l) => l.trim()).filter((l) => l !== ''))].sort()
}

/** 读台账（读不出返回 undefined —— 由 main 判「闸门失效」）。 */
export function 读台账(根: string): 台账 | undefined {
  const p = join(根, 台账路径)
  if (!existsSync(p)) return undefined
  try {
    const v: unknown = JSON.parse(readFileSync(p, 'utf8'))
    if (typeof v !== 'object' || v === null) return undefined
    const { entries } = v as { entries?: unknown }
    if (!Array.isArray(entries)) return undefined
    return { version: 1, entries: entries as 台账['entries'] }
  } catch {
    return undefined
  }
}

function main(): void {
  const 根 = process.cwd()
  const 台账 = 读台账(根)
  if (台账 === undefined) {
    console.error(`✗ 闸门失效：读不出 ${台账路径}（不存在或不是合法 JSON）—— 不能把「读不到」当「没问题」`)
    process.exit(2)
  }
  const 文件 = 变更文件()

  if (process.argv.includes('--print-uncovered')) {
    const 缺 = 文件.filter((f) => 在必做面(f) && !台账.entries.some((e) => 被覆盖(f, e)))
    for (const f of 缺) console.log(f)
    return
  }

  /**
   * **`--fault` 故障注入**（只给闸的自我验证用，`gate-registry` 的 G2 靠它证明「这闸真能红」）：
   * 把台账的覆盖集当空 ⇒ 「必做面有变更却没被覆盖」⇒ 必须 `exit 1`。
   * 为什么不真改台账文件：`跑点` 没有清理回调，改了再还原不可靠（中途失败就留下脏台账）。
   */
  const 注入 = process.argv.includes('--fault')
  const 有效台账 = 注入 ? { version: 1 as const, entries: [] } : 台账
  const 结构错 = 注入 ? [] : 校验台账(台账)
  /**
   * **`--fault` 不许依赖 git 状态**（`U-31`，发布后当场暴露）：原来只把台账清空、文件集仍取自
   * `v<上个标签>..HEAD`——**刚发版时那个范围是空的**，于是「清空台账」也不会产生任何未覆盖项，
   * 闸拿到 `exit 0`，`check:gates` 报 `red-missing`（「抓不住它声称抓的东西」）。
   * 现在注入一个**合成的必做面文件**，与仓库处于哪个 tag 无关。
   */
  const 检查集 = 注入 ? ['packages/core/src/agent/tools/bash.ts'] : 文件
  const 覆盖错 = 校验覆盖(检查集, 有效台账)
  const 全部 = [...结构错, ...覆盖错]
  if (全部.length > 0) {
    for (const v of 全部) console.error(`  [${v.kind}] ${v.detail}`)
    console.error(`\n✗ 对抗审查台账闸：${String(全部.length)} 处问题（改必做面就必须请敌对视角，见 ${台账路径}）`)
    process.exit(1)
  }
  if (台账.entries.length < MIN_条目) {
    console.error(`✗ 闸门失效：台账只有 ${String(台账.entries.length)} 条（下限 ${String(MIN_条目)}）—— 空集上的「全被覆盖」不是检查通过`)
    process.exit(2)
  }
  const 面内 = 文件.filter(在必做面).length
  const 基线 = 台账.entries.filter((e) => e.verdict === 'baseline').length
  console.log(
    `✓ 对抗审查台账自洽：${String(台账.entries.length)} 条记录（其中 ${String(基线)} 条是**基线**：闸上线前的变更，没审过）；`
    + `自 ${上个标签() || '(无标签)'} 以来 ${String(面内)} 个必做面文件变更全部被覆盖`,
  )
}

/**
 * 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
 * 用 `pathToFileURL` 比绝对 URL 比较——按 `file://${argv[1]}` 或 `new URL(argv[1],'file:')` 拼在 Windows 上恒假
 * （argv[1] 是 `D:\...`，拼出来是 `file://D:\...` / `d:/...`，而 `import.meta.url` 是 `file:///D:/...`），
 * 那会让 `npm run check:xxx` 在 Windows 上**静默什么都不做**、退出码照样 0——
 * 2026-12-06 `check:gates` 一次抓到 8 个闸都是这个形状（它们全被判「塞了违规样本却拿到 0」）。
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main()
