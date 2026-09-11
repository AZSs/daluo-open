/**
 * CLI 参数解析（spec/agent-complete.md G5/G6）：命令 + 选项 + 位置参数。
 *
 * 此前 `const prompt = args[1]` 假设位置参数必在第二位——加 `--resume`/`--stream` 后
 * 该假设失效（`daluo run --stream "问"` 会把 `--stream` 当 prompt）。抽成显式解析根治。
 */
import { isAbsolute, join } from 'node:path'
import { sessionsDirOf } from './cli-shared.ts'

/** 需要取值的选项（其余 `--x` 视为布尔 flag）。 */
const VALUE_OPTIONS = new Set(['resume'])

export interface CliArgs {
  command?: string
  /** 位置参数（prompt 等；不含选项与其值）。 */
  positional: string[]
  /** 带值选项。 */
  options: Map<string, string>
  /** 布尔 flag（含 `no-` 形式）。 */
  flags: Set<string>
}

/** 解析 argv（已去掉 node/script 前缀）。 */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const [command, ...rest] = argv
  const positional: string[] = []
  const options = new Map<string, string>()
  const flags = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    if (!a.startsWith('--') || a === '--') {
      positional.push(a)
      continue
    }
    const name = a.slice(2)
    if (VALUE_OPTIONS.has(name)) {
      const v = rest[i + 1]
      if (v !== undefined && !v.startsWith('--')) {
        options.set(name, v)
        i += 1 // 跳过已消费的值
        continue
      }
      flags.add(name) // 缺值 → 当 flag（调用方校验）
      continue
    }
    flags.add(name)
  }
  return { command, positional, options, flags }
}

/**
 * 续跑目标解析（G5）：`ls` 输出的就是 basename，故裸文件名补 `.daluo/sessions/` 前缀——
 * 用户可 `daluo chat --resume s-1.jsonl` 而不必自己拼路径。
 * 含分隔符（相对/绝对路径）→ 原样，尊重用户显式路径。
 */
export function resolveResumeTarget(target: string, cwd: string): string {
  if (isAbsolute(target) || target.includes('/') || target.includes('\\')) return target
  return join(sessionsDirOf(cwd), target)
}
