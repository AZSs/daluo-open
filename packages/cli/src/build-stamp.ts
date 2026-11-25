/**
 * **构建戳与仓 HEAD 的一致性**（2026-11-25）。
 *
 * 为什么要有：`BUILD-STAMP` 此前只有 `scripts/verify-install.ts` 消费（打包那一刻），**运行时没人看**。
 * 代价当天就真踩到了：`dist` 是 11-20 的旧提交构建的，而源码已经改了插件 UI 行 schema ⇒ `daluo tools`
 * 直接 exit 1（旧 core 不认新插件的 `text` 行），排查时第一反应是「产品坏了」。
 *
 * **只在能判的时候出声**：
 * - 跑的是**构建产物**（旁边有 `BUILD-STAMP`；源码直跑没有）；
 * - 从 `dist` 往上能找到 `.git` 且 `git rev-parse HEAD` 拿得到；
 * - 两者不一致。
 *
 * 三条任一不满足就**静默**：npm 全局安装（tarball 里没有 `.git`）不该每次启动都抱怨一句「查不到 HEAD」。
 * 输出走 stderr（stdout 卫生），不拦任何命令（旧 dist 仍可用，只是可能缺新能力）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 从 `dir` 向上找含 `.git` 的目录（最多 6 层，防走到文件系统根）。 */
export function 仓库根Of(dir: string, 存在存在: (p: string) => boolean = existsSync): string | undefined {
  let cur = dir
  for (let i = 0; i < 6; i++) {
    if (存在存在(join(cur, '.git'))) return cur
    const parent = dirname(cur)
    if (parent === cur) return undefined
    cur = parent
  }
  return undefined
}

export interface BuildStampInput {
  /** 正在运行的文件（`process.argv[1]`）；它的旁边应当有 `BUILD-STAMP`。 */
  entry: string
  /** 读文件（测试注入；缺省真 fs）。 */
  readFile?: (p: string) => string
  /** 取 HEAD（测试注入）；返回 `undefined` = 拿不到（不报警）。 */
  headOf?: (repoRoot: string) => string | undefined
}

/**
 * 需要提醒时返回那一行人话；一切正常 / 判不了 → `undefined`（**不静默失败地假装正常**：判不了就是判不了）。
 */
export function buildStampWarning(input: BuildStampInput): string | undefined {
  const 读 = input.readFile ?? ((p: string) => readFileSync(p, 'utf8'))
  const stampFile = join(dirname(input.entry), 'BUILD-STAMP')
  let stamp: string
  try {
    stamp = 读(stampFile).trim()
  } catch {
    return undefined // 源码直跑 / 非构建产物：没有戳就不谈一致性
  }
  if (stamp === '') return undefined
  const root = 仓库根Of(dirname(input.entry))
  if (root === undefined) return undefined // 全局安装（tarball 无 .git）：无从比较
  const head = (input.headOf ?? ((r: string) => {
    try {
      return execFileSync('git', ['-C', r, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      return undefined
    }
  }))(root)
  if (head === undefined || head === '' || head === stamp) return undefined
  return `⚠ 这个 daluo 是从**旧提交**构建的（dist=${stamp.slice(0, 8)}，仓库 HEAD=${head.slice(0, 8)}）——`
    + `可能缺新能力或行为不一致；在仓库里跑一次 \`npm run build\` 即可对齐`
}
