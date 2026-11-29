/**
 * 首次运行引导（spec：首次体验批次2）：交互式问 LLM 三键，写入用户级配置。
 *
 * **触发条件**（对齐 codex `should_show_onboarding` 的自动触发 + sirius 的 env 自动点亮）：
 * - 仅在「**交互式 + 三键不全**」时触发——env 里已配好的用户完全跳过（不打扰）；
 * - 非交互（管道/CI）**不触发**，直接走原有 fail-loud（CI 里挂在交互 prompt 上比报错更糟，
 *   对齐 claudecode「非交互显式 throw」的做法）。
 */
import { 是回环地址 } from '@daluo/core/internal'
import { createInterface } from 'node:readline/promises'

import { 校验引导输入, type 引导字段 } from './onboarding-input.ts'
import { activeProvider, configFilePath, hasCredentials, loadUserConfig, providerNameOf, saveUserConfig, userConfigDir } from './user-config.ts'
import type { ProviderEntry, UserConfig } from './user-config.ts'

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

/**
 * 写**当前提供方**（CLI 的两个入口都用它：引导与 `daluo config`）。
 *
 * **语义：改当前那条**（不是"按地址认条目、地址变了就新增"）——`daluo config` 的意图是
 * 「把我在用的连接改成这样」，改完不该在列表里多出一条孤儿条目。列表的增删由网页那侧做
 * （`POST /provider` 的 add/remove，那是**列表**该有的动作）。没有当前条目时才新建。
 *
 * 读-合并-写：`trustedDirs` 与**其它提供方**原样保留（只写凭证字段会把 `--trust` 先记的
 * 信任目录抹掉——那是踩过的坑，spec/onboarding.md 批次2 记着）。
 */
function saveActiveProvider(
  existing: UserConfig,
  patch: { baseUrl: string; apiKey: string; model: string; contextWindowTokens?: string },
): { config: UserConfig; id: string } {
  const list = [...(existing.providers ?? [])]
  const current = activeProvider(existing)
  const at = current === undefined ? -1 : list.findIndex((p) => p.id === current.id)
  const id = at >= 0 ? list[at]!.id : `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const entry: ProviderEntry = {
    id,
    name: at >= 0 ? list[at]!.name : providerNameOf(patch.baseUrl),
    baseUrl: patch.baseUrl,
    apiKey: patch.apiKey,
    model: patch.model,
    ...(patch.contextWindowTokens ? { contextWindowTokens: patch.contextWindowTokens } : {}),
  }
  if (at >= 0) list[at] = entry
  else list.push(entry)
  return { config: { ...existing, providers: list, activeProviderId: id }, id }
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
  const cur = activeProvider(existing)
  if (hasCredentials({
    DALUO_LLM_BASE_URL: merged.DALUO_LLM_BASE_URL ?? cur?.baseUrl,
    DALUO_LLM_API_KEY: merged.DALUO_LLM_API_KEY ?? cur?.apiKey,
    DALUO_LLM_MODEL: merged.DALUO_LLM_MODEL ?? cur?.model,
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
    const baseUrl = await 问且验(ask, write, 'baseUrl', `API 地址 [${DEFAULTS.baseUrl}]: `, DEFAULTS.baseUrl)
    const apiKey = await 问且验(ask, write, 'apiKey', 'API Key（本机 endpoint 可留空）: ', undefined, baseUrl === null ? {} : { baseUrl })
    const model = await 问且验(ask, write, 'model', `模型名 [${DEFAULTS.model}]: `, DEFAULTS.model)
    if (baseUrl === null || model === null) {
      write('\n配置已取消（连续三次输入不合格）。可稍后运行 `daluo config`。\n\n')
      return { onboarded: false }
    }
    if (apiKey === null) {
      write('\n配置已取消（连续三次输入不合格）。可稍后运行 `daluo config`。\n\n')
      return { onboarded: false }
    }
    if (apiKey === '' && !是回环地址(baseUrl)) {
      write('\n未填写 API Key，已跳过。可稍后运行 `daluo config` 重新配置。\n\n')
      return { onboarded: false }
    }
    // 读-合并-写（spec/onboarding.md 批次2）：全量带上 existing——只写三键会把 `--trust` 先记的
    // trustedDirs 抹掉（无凭证跑 `daluo run --trust` 即触发），下次同目录又弹信任确认（trust.ts 同款做法）
    const entry = saveActiveProvider(existing, { baseUrl, apiKey, model })
    await saveUserConfig(configFilePath(configHome), entry.config)
    write(`\n✓ 已保存到 ${configFilePath(configHome)}\n\n`)
    return { onboarded: true, saved: { baseUrl, apiKey, model } }
  } catch {
    write('\n配置已取消。可稍后运行 `daluo config`。\n\n')
    return { onboarded: false }
  } finally {
    close?.()
  }
}

/**
 * **问了就校验**（`D-20`）：不合格当场说清原因并重问（最多 3 次）。
 *
 * 为什么不在保存后才报：用户粘错栏时人就停在那一行，当场说「这看起来是 API Key」他能立刻改；
 * 等 `serve` 才炸「非法值 DALUO_LLM_BASE_URL」，他会以为配置坏了，而不是"我填错了一个字段"。
 */
async function 问且验(
  ask: ((q: string) => Promise<string>) | undefined,
  write: (s: string) => void,
  字段: 引导字段,
  问题: string,
  缺省?: string,
  上下文: { baseUrl?: string } = {},
): Promise<string | null> {
  for (let 第 = 1; 第 <= 3; 第 += 1) {
    const 原文 = ((await ask?.(问题)) ?? '').trim()
    const 值 = 原文 === '' && 缺省 !== undefined ? 缺省 : 原文
    const 验 = 校验引导输入(字段, 值, 上下文)
    if (验.ok) return 值
    write(`\n  ✗ ${验.原因}\n\n`)
  }
  return null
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
    const cur = activeProvider(existing)
    write(`\n配置 LLM 凭证（回车保留现值；保存到 ${file}）\n\n`)
    const baseUrl = await 问且验(ask, write, 'baseUrl', `API 地址 [${cur?.baseUrl ?? DEFAULTS.baseUrl}]: `, cur?.baseUrl ?? DEFAULTS.baseUrl)
    const apiKey = await 问且验(ask, write, 'apiKey', `API Key${cur?.apiKey ? ' [已设置，回车保留]' : ''}（本机 endpoint 可留空）: `, cur?.apiKey ?? '', { baseUrl: baseUrl ?? '' })
    const model = await 问且验(ask, write, 'model', `模型名 [${cur?.model ?? DEFAULTS.model}]: `, cur?.model ?? DEFAULTS.model)
    if (baseUrl === null || apiKey === null || model === null) {
      write('\n配置已取消（连续三次输入不合格）。\n\n')
      return
    }
    // 模型上下文窗口：**客户自己声明**（2026-09-15 用户裁定）。窗口是提供商属性、随模型而变，
    // 我们不替客户猜（猜小 → 每轮压缩的活锁；猜大 → 撞窗口 400）。留空 = 按保守兜底 128k 压缩。
    const win = (await ask(`模型上下文窗口 tokens（可留空=按保守默认 128k；如 128000 / 1000000）${cur?.contextWindowTokens ? ` [${cur.contextWindowTokens}]` : ''}: `)).trim() || cur?.contextWindowTokens
    // 读-合并-写（同上）：重配只动**当前提供方**那几个字段，不抹 trustedDirs、也不动别的提供方
    const entry = saveActiveProvider(existing, { baseUrl, apiKey, model, ...(win ? { contextWindowTokens: win } : {}) })
    await saveUserConfig(file, entry.config)
    write(`\n✓ 已保存到 ${file}\n\n`)
  } finally {
    close?.()
  }
}
