/**
 * 首次运行引导（spec：首次体验批次2）：交互式问 LLM 三键，写入用户级配置。
 *
 * **触发条件**（对齐 codex `should_show_onboarding` 的自动触发 + sirius 的 env 自动点亮）：
 * - 仅在「**交互式 + 三键不全**」时触发——env 里已配好的用户完全跳过（不打扰）；
 * - 非交互（管道/CI）**不触发**，直接走原有 fail-loud（CI 里挂在交互 prompt 上比报错更糟，
 *   对齐 claudecode「非交互显式 throw」的做法）。
 */
import { createInterface } from 'node:readline/promises'

import { configFilePath, hasCredentials, loadUserConfig, saveUserConfig, userConfigDir } from './user-config.ts'

export interface EnsureCredentialsInput {
  cwd: string
  processEnv: Record<string, string | undefined>
  /** 显式注入的 env（测试用；优先级同 process.env）。 */
  extraEnv?: Record<string, string | undefined>
  /** stdin/stdout 是否 TTY——非 TTY 不引导（管道/CI）。 */
  isTTY: boolean
  /** 提示输出（缺省 stderr——不污染 stdout 的结果输出）。 */
  write?: (s: string) => void
  /** 逐项提问（测试注入；缺省 readline）。 */
  ask?: (question: string) => Promise<string>
  /** 用户配置目录（缺省按 XDG 规则推）。 */
  configHome?: string
}

export interface EnsureCredentialsResult {
  /** true = 本次做了引导（供调用方提示/测试断言）。 */
  onboarded: boolean
  /** 引导得到的配置（若有）。 */
  saved?: { baseUrl: string; apiKey: string; model: string }
}

/** 常见 provider 的默认值（用户直接回车即用，降低首次门槛）。 */
const DEFAULTS = {
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
} as const

/**
 * 确保有可用凭证。三键已全 → 直接返回（不动）。
 * 否则：TTY 下引导并写入用户配置；非 TTY 下原样返回（让后续 loadLlmConfig fail-loud）。
 */
export async function ensureCredentials(input: EnsureCredentialsInput): Promise<EnsureCredentialsResult> {
  const merged = { ...input.processEnv, ...input.extraEnv }
  // 已配齐（env / 用户配置 / .env 任一来源）→ 不打扰
  if (hasCredentials(merged)) return { onboarded: false }
  const configHome = input.configHome ?? userConfigDir(input.processEnv)
  const existing = await loadUserConfig(configFilePath(configHome))
  if (hasCredentials({
    DALUO_LLM_BASE_URL: merged.DALUO_LLM_BASE_URL ?? existing.baseUrl,
    DALUO_LLM_API_KEY: merged.DALUO_LLM_API_KEY ?? existing.apiKey,
    DALUO_LLM_MODEL: merged.DALUO_LLM_MODEL ?? existing.model,
  })) return { onboarded: false }

  if (!input.isTTY) return { onboarded: false } // 非交互：交给 fail-loud，不挂起

  const write = input.write ?? ((s: string) => process.stderr.write(s))
  let close: (() => void) | undefined
  let ask = input.ask
  if (!ask) {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    ask = (q: string) => rl.question(q)
    close = () => rl.close()
  }

  try {
    write('\ndaluo 首次使用：需要 LLM 凭证（只需配一次，之后所有项目通用）。\n\n')
    const baseUrl = (await ask(`API 地址 [${DEFAULTS.baseUrl}]: `)).trim() || DEFAULTS.baseUrl
    const apiKey = (await ask('API Key: ')).trim()
    const model = (await ask(`模型名 [${DEFAULTS.model}]: `)).trim() || DEFAULTS.model
    if (!apiKey) {
      write('\n未填写 API Key，已跳过。可稍后运行 `daluo config` 重新配置。\n\n')
      return { onboarded: false }
    }
    // 读-合并-写（spec/onboarding.md 批次2）：全量带上 existing——只写三键会把 `--trust` 先记的
    // trustedDirs 抹掉（无凭证跑 `daluo run --trust` 即触发），下次同目录又弹信任确认（trust.ts 同款做法）
    await saveUserConfig(configFilePath(configHome), { ...existing, baseUrl, apiKey, model })
    write(`\n✓ 已保存到 ${configFilePath(configHome)}\n\n`)
    return { onboarded: true, saved: { baseUrl, apiKey, model } }
  } catch {
    write('\n配置已取消。可稍后运行 `daluo config`。\n\n')
    return { onboarded: false }
  } finally {
    close?.()
  }
}

/** `daluo config`：显式重新配置（已有值时回车保留）。 */
export async function runConfigCommand(input: {
  processEnv: Record<string, string | undefined>
  configHome?: string
  write?: (s: string) => void
  ask?: (q: string) => Promise<string>
}): Promise<void> {
  const write = input.write ?? ((s: string) => process.stderr.write(s))
  const configHome = input.configHome ?? userConfigDir(input.processEnv)
  const file = configFilePath(configHome)
  const existing = await loadUserConfig(file)

  let close: (() => void) | undefined
  let ask = input.ask
  if (!ask) {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    ask = (q: string) => rl.question(q)
    close = () => rl.close()
  }
  try {
    write(`\n配置 LLM 凭证（回车保留现值；保存到 ${file}）\n\n`)
    const baseUrl = (await ask(`API 地址 [${existing.baseUrl ?? DEFAULTS.baseUrl}]: `)).trim() || existing.baseUrl || DEFAULTS.baseUrl
    const apiKey = (await ask(`API Key${existing.apiKey ? ' [已设置，回车保留]' : ''}: `)).trim() || existing.apiKey || ''
    const model = (await ask(`模型名 [${existing.model ?? DEFAULTS.model}]: `)).trim() || existing.model || DEFAULTS.model
    // 模型上下文窗口：**客户自己声明**（2026-09-15 用户裁定）。窗口是提供商属性、随模型而变，
    // 我们不替客户猜（猜小 → 每轮压缩的活锁；猜大 → 撞窗口 400）。留空 = 按保守兜底 128k 压缩。
    const win = (await ask(`模型上下文窗口 tokens（可留空=按保守默认 128k；如 128000 / 1000000）${existing.contextWindowTokens ? ` [${existing.contextWindowTokens}]` : ''}: `)).trim() || existing.contextWindowTokens
    // 读-合并-写（同上）：重配只动凭证字段，不抹既有 trustedDirs（否则等价于清空信任状态）
    await saveUserConfig(file, { ...existing, baseUrl, apiKey, model, ...(win ? { contextWindowTokens: win } : {}) })
    write(`\n✓ 已保存到 ${file}\n\n`)
  } finally {
    close?.()
  }
}
