/**
 * 权限策略（spec/policy.md）：cwd 白名单 + bash 禁命令，挂在 before/tool 决策点。
 * 拒绝不 throw——return { __policyDenied: 原因 } 标记，tool-dispatch 识别转 error result 回 LLM。
 * 哨兵 __policyDenied 是策略与 dispatch 层契约（spec 明示），只在内存 call 传递，不进事件日志。
 */
import { resolve, isAbsolute, relative } from 'node:path'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { BASH, READ_FILE, WRITE_FILE } from './tools/names.ts'

/** 策略拒绝标记（tool-dispatch 识别 → error result）。 */
export interface PolicyDenied {
  __policyDenied: string
}

export type PolicyInput = Record<string, unknown> & Partial<PolicyDenied>

export function isPolicyDenied(input: unknown): input is PolicyDenied {
  return typeof input === 'object' && input !== null && '__policyDenied' in input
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

    // read_file / write_file：路径逃逸 cwd → 拒绝；放行时把相对 path 重写为 cwd 内绝对
    // （自审补：原放行原样相对串，工具按进程 cwd 解析会偏离 config.cwd 白名单）
    if (call.toolName === READ_FILE || call.toolName === WRITE_FILE) {
      const path = typeof input.path === 'string' ? input.path : ''
      if (path && !isWithinCwd(config.cwd, path)) {
        return { ...call, input: { __policyDenied: `路径在允许的工作目录之外：${path}` } }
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
