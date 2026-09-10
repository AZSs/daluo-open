/**
 * 权限策略（spec/policy.md + 演进）：cwd 白名单 + bash 禁命令/规则 DSL + Profile 三档自动放行 gate。
 * 挂在 before/tool 决策点。拒绝不 throw——return { __policyDenied: 原因 } 标记，tool-dispatch 转 error result 回 LLM。
 * ask 哨兵 __policyAsk：动作命中 → dispatch 经 askUser 通道问用户（无通道 fail-safe deny）。
 * 哨兵是策略与 dispatch 层契约（spec 明示），只在内存 call 传递，不进事件日志。
 * Profile 语义（对齐 sirius sandbox-policy）：danger-full 仅凭规则放行；workspace/read-only 需 OS 沙箱激活或
 * 只读安全命令才自动放行，否则降级 ask。
 */
import { resolve, isAbsolute, relative, sep } from 'node:path'
import type { PendingToolCall } from '../hooks/decision-points.ts'
import { BASH, EDIT, LSP, READ_FILE, WRITE_FILE } from './tools/names.ts'
import { hasActiveSandbox } from './tools/sandbox.ts'
import { matchBashRules, tokenizeCommand, type BashRule } from './bash-rules.ts'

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

export type PolicyProfile = 'read-only' | 'workspace' | 'danger-full'

export interface PolicyConfig {
  /** 工具作用域：read/write 路径须在 cwd 内，bash 默认在此执行。 */
  cwd: string
  /** bash 禁命令（子串匹配，命中即拒）；缺省用 DEFAULT_FORBIDDEN。 */
  forbiddenCommands?: string[]
  /** 放行 bash 时注入 OS 级 sandbox（spec/sandbox.md）：workspace 写白名单 + 禁网。 */
  enableBashSandbox?: boolean
  /**
   * Profile 三档（对齐 sirius Profile）：控制「放行」能否自动。
   * danger-full（缺省）= 规则放行即自动；workspace = 需 OS 沙箱激活否则副作用命令降 ask；read-only = 只读安全命令自动、其余副作用 ask。
   */
  profile?: PolicyProfile
  /** bash 规则 DSL（对齐 sirius bash_rules）：token 前缀 first-match，覆盖同程序子串近似。 */
  bashRules?: readonly BashRule[]
  /**
   * ask 规则（spec/c1-permission-ask.md）：命中 → __policyAsk（用户确认），非直接放行。
   * deny 硬规则（禁命令/逃逸）优先于 ask。缺省无 ask = 现状 allow/deny 两态。
   * paths：read/write 的 cwd 内路径（文件/目录前缀命中）；commands：bash 命令含子串。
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

/** 只读安全命令（read-only/workspace profile 下自动放行，不打扰用户）。 */
export const SAFE_READONLY_PROGRAMS = new Set(['cat', 'ls', 'pwd', 'echo', 'head', 'tail', 'wc', 'grep', 'rg'])

export type ToolPolicy = (call: PendingToolCall) => PendingToolCall

/** 路径是否在 cwd 内（resolve 后校验，防 ../ 逃逸）。 */
function isWithinCwd(cwd: string, path: string): boolean {
  const target = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
  const rel = relative(resolve(cwd), target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** bash 命令自动放行 gate：danger-full 全放；只读安全命令放；read-only 其余 ask；workspace 需 OS 沙箱激活。 */
function bashAutoApprove(profile: PolicyProfile, config: PolicyConfig, program: string | undefined): boolean {
  if (profile === 'danger-full') return true
  if (program !== undefined && SAFE_READONLY_PROGRAMS.has(program)) return true
  if (profile === 'read-only') return false // 有副作用/非只读 → ask
  // workspace：OS 沙箱激活（darwin seatbelt / linux bwrap）才 auto
  return config.enableBashSandbox === true && hasActiveSandbox()
}

/** 路径类工具放行 gate：read-only profile 下只读 read_file 自动，write/edit 降 ask；danger/workspace 规则内自动。 */
function pathToolAutoApprove(profile: PolicyProfile, toolName: string): boolean {
  if (profile !== 'read-only') return true
  return toolName === READ_FILE
}

export function createPolicy(config: PolicyConfig): ToolPolicy {
  const forbidden = config.forbiddenCommands ?? DEFAULT_FORBIDDEN
  const askPaths = config.ask?.paths ?? []
  const askCommands = config.ask?.commands ?? []
  const profile = config.profile ?? 'danger-full'
  return (call) => {
    const input = (call.input ?? {}) as PolicyInput

    // bash：禁命令子串 → DSL → 逃逸 → ask 规则 → 放行（含 profile gate）
    if (call.toolName === BASH) {
      const command = typeof input.command === 'string' ? input.command : ''
      for (const bad of forbidden) {
        if (command.includes(bad)) {
          return { ...call, input: { __policyDenied: `bash 命令被策略禁止：${bad}` } }
        }
      }
      // 路径逃逸命令（cd 到 cwd 外 / 绝对路径前缀）→ 拒绝
      if (command.includes('cd /') || /^(?:sudo\s+)?\//.test(command.trim())) {
        return { ...call, input: { __policyDenied: 'bash 命令试图逃逸工作目录（cd / 或绝对路径）' } }
      }
      // 规则 DSL（token 前缀 first-match；歧义分词 → 不命中回落启发式）
      const tokens = tokenizeCommand(command)
      const rule = (config.bashRules?.length ?? 0) > 0 ? matchBashRules(config.bashRules ?? [], tokens) : undefined
      if (rule) {
        const program = tokens.ok ? tokens.tokens[0] : undefined
        if (rule.action === 'deny') {
          return { ...call, input: { __policyDenied: `bash 规则禁止 ${rule.program}` } }
        }
        if (rule.action === 'ask' || !bashAutoApprove(profile, config, program)) {
          return { ...call, input: { ...input, __policyAsk: `bash 需用户确认（规则 ${rule.program} action=${rule.action}）：${command}` } }
        }
        // allow 且可自动放行 → 落到尾部注入放行
        return bashAllowedInput(call, input, config, command)
      }
      // ask 规则（子串）
      for (const c of askCommands) {
        if (command.includes(c)) {
          return { ...call, input: { ...input, __policyAsk: `bash 命令需用户确认（命中规则 "${c}"）：${command}` } }
        }
      }
      const program = tokens.ok ? tokens.tokens[0] : undefined
      if (!bashAutoApprove(profile, config, program)) {
        return { ...call, input: { ...input, __policyAsk: `bash 命令需用户确认（profile=${profile} 非自动放行）：${command}` } }
      }
      return bashAllowedInput(call, input, config, command)
    }

    // read_file / write_file / edit / lsp：路径逃逸 cwd → 拒绝；ask paths 命中 → 问用户；read-only profile gate
    // lsp 是只读路径工具（不参与 read-first 门，只受 cwd 白名单约束）。
    if (call.toolName === READ_FILE || call.toolName === WRITE_FILE || call.toolName === EDIT || call.toolName === LSP) {
      const path = typeof input.path === 'string' ? input.path : ''
      if (path && !isWithinCwd(config.cwd, path)) {
        return { ...call, input: { __policyDenied: `路径在允许的工作目录之外：${path}` } }
      }
      if (path) {
        const abs = isAbsolute(path) ? path : resolve(config.cwd, path)
        for (const ap of askPaths) {
          if (abs === resolve(config.cwd, ap) || abs.startsWith(resolve(config.cwd, ap) + sep)) {
            return { ...call, input: { ...input, __policyAsk: `${call.toolName} ${ap} 需用户确认（路径 ${abs}）` } }
          }
        }
      }
      if (path && !isAbsolute(path)) {
        return { ...call, input: { ...input, path: resolve(config.cwd, path) } }
      }
      if (call.toolName === WRITE_FILE || call.toolName === EDIT) {
        if (!pathToolAutoApprove(profile, call.toolName)) {
          return { ...call, input: { ...input, __policyAsk: `${call.toolName} 需用户确认（profile=read-only）：${path}` } }
        }
      }
      return call
    }

    return call // 非路径工具放行
  }
}

/** bash 放行注入（cwd + 可选 sandbox）——deny/ask 之外共用。 */
function bashAllowedInput(
  call: PendingToolCall,
  input: PolicyInput,
  config: PolicyConfig,
  command: string,
): PendingToolCall {
  void command
  return {
    ...call,
    input: {
      ...input,
      cwd: config.cwd,
      ...(config.enableBashSandbox ? { sandbox: { workspace: config.cwd } } : {}),
    },
  }
}
