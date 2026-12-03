/**
 * CLI 参数解析（spec/agent-complete.md G5/G6）：命令 + 选项 + 位置参数。
 *
 * 此前 `const prompt = args[1]` 假设位置参数必在第二位——加 `--resume`/`--stream` 后
 * 该假设失效（`daluo run --stream "问"` 会把 `--stream` 当 prompt）。抽成显式解析根治。
 */
import { isAbsolute, join } from 'node:path'
import { sessionsDirOf } from './cli-shared.ts'

/** 需要取值的选项（其余 `--x` 视为布尔 flag）。导出给子命令**增量**注册自己的带值选项（别再抄一份）。 */
export const VALUE_OPTIONS = new Set(['resume', 'persona', 'permission-mode', 'agent'])

export interface CliArgs {
  command?: string
  /** 位置参数（prompt 等；不含选项与其值）。 */
  positional: string[]
  /** 带值选项。 */
  options: Map<string, string>
  /** 布尔 flag（含 `no-` 形式）。 */
  flags: Set<string>
  /** 重复给的带值选项（第二次及以后；调用方可据此 fail loud）。 */
  repeated: Set<string>
  /** 带值选项**缺值**（`--resume` 后没跟值）——调用方必须报错，不许静默当布尔用（见 missingValueError）。 */
  missingValues: Set<string>
}

export interface ParseCliArgsOptions {
  /**
   * 本命令需要取值的选项（缺省用全局 VALUE_OPTIONS）。子命令注入自己的带值选项
   * （如 workspace 的 `--title`/`--before`），而不是另起第二套解析器——两套解析器会漂移
   * （此前 workspace 私有的一份把任何 `--x` 的下一个参数都吞掉）。
   */
  valueOptions?: readonly string[]
}

/** 解析 argv（已去掉 node/script 前缀）。 */
export function parseCliArgs(argv: readonly string[], opts: ParseCliArgsOptions = {}): CliArgs {
  const valueOptions = opts.valueOptions === undefined ? VALUE_OPTIONS : new Set(opts.valueOptions)
  const [command, ...rest] = argv
  const positional: string[] = []
  const options = new Map<string, string>()
  const flags = new Set<string>()
  const missingValues = new Set<string>()
  const repeated = new Set<string>()
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!
    if (!a.startsWith('--') || a === '--') {
      positional.push(a)
      continue
    }
    const eq = a.indexOf('=')
    if (eq > 2) {
      const name = a.slice(2, eq)
      if (valueOptions.has(name)) {
        const v = a.slice(eq + 1)
        if (v === '') {
          flags.add(name)
          missingValues.add(name)
        } else {
          if (options.has(name)) repeated.add(name)
          options.set(name, v)
        }
        continue
      }
    }
    const name = a.slice(2)
    if (valueOptions.has(name)) {
      const v = rest[i + 1]
      if (v !== undefined && !v.startsWith('--')) {
        if (options.has(name)) repeated.add(name)
        options.set(name, v)
        i += 1 // 跳过已消费的值
        continue
      }
      // 缺值：仍记进 flags（既有语义），但单独点名到 missingValues——调用方必须报错
      // （此前只写「调用方校验」而 run.ts 没做，`daluo run "问" --resume` 静默开了新会话）
      flags.add(name)
      missingValues.add(name)
      continue
    }
    flags.add(name)
  }
  return { command, positional, options, flags, missingValues, repeated }
}

/**
 * 带值选项缺值的报错文案（fail loud，不静默降级成 flag）。返回文案；无缺值 → undefined。
 * 为什么抽成纯函数：判定收敛在一处（run/chat 等入口共用），且可单测——
 * 丢 resume 意图是最难自查的一类静默失败（对齐 chat 的「--resume 文件不存在 → fail loud」精神）。
 */
export function missingValueError(parsed: CliArgs, flag: string): string | undefined {
  if (!parsed.missingValues.has(flag)) return undefined
  return `--${flag} 缺值（要省略就整个去掉 --${flag}）`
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
