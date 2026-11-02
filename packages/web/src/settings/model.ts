/**
 * 设置面板「模型」页的**纯逻辑 + 编排**（旧页面 `page.js:4311-4340` 的 `loadModelPage` 与
 * `page.js:4296-4310` 的「保存为默认」）。
 *
 * 数据只有一条路：`store.models`（`GET /models` 的 `groups`，每组分提供方）、`store.currentModel`、
 * `store.defaultModel`。真实值在服务端，页面不拼自己的模型表。
 *
 * 「默认」的动作：旧页面发 `POST /settings {models:{default}}`——**当前服务端 `/settings` 白名单
 * 只有六个 ui 键**（`server.ts:3601-3665`），那条路存不上；服务端真正会存默认的是
 * `POST /session-model`（`server.ts:2020-2037`，不带 session 时只存默认、不写会话日志）。
 * 这里按服务端为准走后者，并把服务端的 `defaultSaved` 如实转出。
 */
import type { ModelGroup } from '../lib/types.ts'

import { asRecord, asString, errorMessage, type SettingsApi } from './api.ts'

export interface ModelRowView {
  name: string
  contextWindowTokens: string
  /** 本会话当前用的那个。 */
  current: boolean
  /** 新会话默认那个。 */
  isDefault: boolean
  /** 窗口徽章（旧 `windowBadge`：1M / 128K / 8000），空串 = 不画徽章。 */
  badge: string
}

export interface ModelGroupView {
  id: string
  name: string
  baseUrl: string
  active: boolean
  /** 这个提供方的目录取不到时的原话（服务端 `/models` 的 `groups[].failure`）。 */
  failure?: string
  rows: ModelRowView[]
}

/**
 * 窗口数字 → 徽章（旧 `windowBadge` 逐字口径）：>=1M 且整百万 → `1M`；>=1000 且整千 → `128K`；
 * 其余原样；非数字/<=0 不画。**只做展示**，真值（字符串）始终在行里。
 */
export function windowBadge(tokens: unknown): string {
  const n = Number(tokens)
  if (!Number.isFinite(n) || n <= 0) return ''
  if (n >= 1000000 && n % 100000 === 0) return `${n / 1000000}M`
  if (n >= 1000 && n % 1000 === 0) return `${n / 1000}K`
  return String(n)
}

/** `GET /models` 的分组目录 → 视图（当前/默认标记 + 徽章一次算清，组件只画）。 */
export function modelGroupsView(
  groups: readonly ModelGroup[],
  current: string | null,
  defaultModel: string | null,
): ModelGroupView[] {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    baseUrl: group.baseUrl,
    active: group.active,
    ...(group.failure === undefined ? {} : { failure: group.failure }),
    rows: group.models.map((model) => ({
      name: model.name,
      contextWindowTokens: model.contextWindowTokens,
      current: current !== null && model.name === current,
      isDefault: defaultModel !== null && model.name === defaultModel,
      badge: windowBadge(model.contextWindowTokens),
    })),
  }))
}

/**
 * 目录摘要：总数 + 其中多少是 provider 真回的 + 设置里「已知模型」补的（只有 provider 拿到时才相等，
 * 不能把合并数说成"provider 给了这么多"），再逐组带上失败原因。口径同旧 `loadModelPage`。
 */
export function catalogSummary(
  groups: readonly ModelGroup[],
  current: string | null = null,
  defaultModel: string | null = null,
): string {
  if (groups.length === 0) {
    return '取不到模型目录：GET /models 没有回任何分组（没有提供方，或请求失败）——去「提供方」页配一条。'
  }
  // 平表口径同 `GET /models` 的 `models`：分组里的模型 ∪ 当前值 ∪ 默认值（当前值可能早就不在任何
  // 一家的目录里，但它仍必须能显示——旧页面这条纪律在 `server.ts:1899-1906`）。
  const 名称 = new Set<string>()
  for (const group of groups) for (const model of group.models) 名称.add(model.name)
  if (current !== null && current !== '') 名称.add(current)
  if (defaultModel !== null && defaultModel !== '') 名称.add(defaultModel)
  const 探到 = groups.reduce((sum, group) => sum + group.probedCount, 0)
  const extra = 名称.size > 探到 ? `，另有 ${名称.size - 探到} 个来自设置里的「已知模型」` : ''
  const 失败 = groups
    .filter((group) => group.failure !== undefined)
    .map((group) => `${group.name}：${group.failure ?? ''}`)
  const 失败句 = 失败.length === 0 ? '' : `；目录取不到——${失败.join('；')}`
  return `${名称.size} 个可选（provider 回了 ${探到} 个${extra}）${失败句}`
}

/** 「本会话当前」那行的值（取不到就如实说，不编一个模型名）。 */
export function currentModelText(current: string | null): string {
  return current === null ? '（还没有会话；新会话用默认模型）' : current
}

/** 「新会话默认」那行的值。 */
export function defaultModelText(defaultModel: string | null): string {
  return defaultModel === null ? '（服务端没给默认值）' : defaultModel
}

export interface DefaultModelResult {
  ok: boolean
  /** 面板内回执（成功/失败都是人话）。 */
  notice: string
}

/** 存「新会话默认」：`POST /session-model`（不带 session ⇒ 只存默认）。 */
export async function saveDefaultModel(api: SettingsApi, model: string): Promise<DefaultModelResult> {
  const 目标 = model.trim()
  if (目标 === '') return { ok: false, notice: '先选一个模型' }
  try {
    const record = asRecord(await api.setDefaultModel(目标))
    if (record !== null && record.defaultSaved === false) {
      return { ok: true, notice: `选择已记下，但默认没存上（服务端原话：没写进设置文件）` }
    }
    const saved = record === null ? 目标 : asString(record.model, 目标)
    return { ok: true, notice: `已存：新会话默认 ${saved}` }
  } catch (error) {
    return { ok: false, notice: `没存上：${errorMessage(error)}` }
  }
}
