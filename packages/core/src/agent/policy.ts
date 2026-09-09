/**
 * 权限策略（spec/policy.md）：cwd 白名单 + bash 禁命令，挂在 before/tool 决策点。
 * 拒绝不 throw——return { __policyDenied: 原因 } 标记，tool-dispatch 识别转 error result 回 LLM。
 * 哨兵 __policyDenied 是策略与 dispatch 层契约（spec 明示），只在内存 call 传递，不进事件日志。
 */
import { resolve, isAbsolute, relative, sep } from 'node:path'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { BASH, READ_FILE, WRITE_FILE } from './tools/names.ts'

/** 策略拒绝标记（tool-dispatch 识别 → error result）。 */
export interface PolicyDenied {
  __policyDenied: string
}

/** 策略 ask 标记（spec/c1-permission-ask.md）：动作命中 ask 规则 → dispatch 经 askUser 通道问用户。不进事件日志。 */
export interface PolicyAsk {
  __policyAsk: string
}

export type PolicyInput = Record<string, unknown> & Partial<PolicyDenied> & Partial<PolicyAsk>

export function isPolicyDenied(input: unknown): input is PolicyDenied {
  return typeof input === 'object' && input !== null && '__policyDenied' in input
}

export function isPolicyAsk(input: unknown): input is PolicyAsk {
  return typeof input === 'object' && input !== null && '__policyAsk' in input
}

export interface PolicyConfig {
  /** 工具作用域：read/write 路径须在 cwd 内，bash 默认在此执行。 */
  cwd: string
  /** bash 禁命令（子串匹配，命中即拒）；缺省用 DEFAULT_FORBIDDEN。 */
  forbiddenCommands?: string[]
  /**
   * 放行 bash 时注入 OS 级 sandbox（spec/sandbox.md）：input.sandbox.workspace=cwd →
   * darwin 下 sandbox-exec 黑名单（禁写破坏面 + 禁网）。产品默认安全装配开启；测试可关保语义。
   */
  enableBashSandbox?: boolean
  /**
   * ask 规则（spec/c1-permission-ask.md）：命中 → __policyAsk（用户确认），非直接放行。
   * deny 硬规则（禁命令/逃逸）优先于 ask。缺省无 ask = 现状 allow/deny 两态。
   * paths：read/write 的 cwd 内路径（相对 cwd 或绝对，文件/目录前缀命中）；commands：bash 命令含子串。
   */
  ask?: {
    paths?: string[]
    commands?: string[]
  }
}

/** 默认禁命令表（spec/policy.md 决策 2）——createPolicy 未显式传时兜底危险命令。 */
export const DEFAULT_FORBIDDEN = [
  'rm -rf /',
  'rm -fr /',
  'mkfs',
  'dd if=',
  'shutdown',
  'reboot',
  ':(){:|:&};:', // fork 炸弹
  'chmod -R 777 /',
]

export type ToolPolicy = (call: PendingToolCall) => PendingToolCall

/** 路径是否在 cwd 内（resolve 后校验，防 ../ 逃逸）。 */
function isWithinCwd(cwd: string, path: string): boolean {
  const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
  const rel = relative(resolve(cwd), target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function createPolicy(config: PolicyConfig): ToolPolicy {
  const forbidden = config.forbiddenCommands ?? DEFAULT_FORBIDDEN
  const askPaths = config.ask?.paths ?? []
  const askCommands = config.ask?.commands ?? []
  return (call) => {
    const input = (call.input ?? {}) as PolicyInput

    // bash：禁命令命中 → 拒绝
    if (call.toolName === BASH) {
      const command = typeof input.command === 'string' ? input.command : ''
      for (const bad of forbidden) {
        if (command.includes(bad)) {
          return { ...call, input: { __policyDenied: `bash 命令被策略禁止：${bad}` } }
        }
      }
      // 路径逃逸命令（cd 到 cwd 外 / 绝对路径前缀）→ 拒绝；注入 cwd 让命令默认在工作目录执行
      if (command.includes('cd /') || /^(?:sudo\s+)?\//.test(command.trim())) {
        return { ...call, input: { __policyDenied: 'bash 命令试图逃逸工作目录（cd / 或绝对路径）' } }
      }
      // ask 规则：命令命中 ask.commands 子串 → 问用户（deny 硬规则已优先，见上）
      for (const c of askCommands) {
        if (command.includes(c)) {
          return { ...call, input: { ...input, __policyAsk: `bash 命令需用户确认（命中规则 "${c}"）：${command}` } }
        }
      }
      // 放行：注入 cwd（白名单执行目录）；enableBashSandbox → 注入 sandbox.workspace 走 OS 沙箱
      return {
        ...call,
        input: {
          ...input,
          cwd: config.cwd,
          ...(config.enableBashSandbox ? { sandbox: { workspace: config.cwd } } : {}),
        },
      }
    }

    // read_file / write_file：路径逃逸 cwd → 拒绝；ask paths 命中 → 问用户；放行重写为 cwd 内绝对
    if (call.toolName === READ_FILE || call.toolName === WRITE_FILE) {
      const path = typeof input.path === 'string' ? input.path : ''
      if (path && !isWithinCwd(config.cwd, path)) {
        return { ...call, input: { __policyDenied: `路径在允许的工作目录之外：${path}` } }
      }
      if (path) {
        const abs = isAbsolute(path) ? path : resolve(config.cwd, path)
        for (const ap of askPaths) {
          if (abs === resolve(config.cwd, ap) || abs.startsWith(resolve(config.cwd, ap) + sep)) {
            // ask 哨兵与原因一起保留（allow 后 executeCall 清哨兵继续用原 input）
            return { ...call, input: { ...input, __policyAsk: `${call.toolName} ${ap} 需用户确认（路径 ${abs}）` } }
          }
        }
      }
      if (path && !isAbsolute(path)) {
        // 相对路径：resolve 成 config.cwd 内绝对，保证工具执行与白名单判定一致
        return { ...call, input: { ...input, path: resolve(config.cwd, path) } }
      }
      return call
    }

    return call // 非路径工具放行
  }
}
