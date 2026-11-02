/**
 * 设置面板「提供方」页的**纯逻辑 + 编排**（旧页面 `page.js:1560-2050` 的 `pv*` 一族）。
 *
 * 服务端契约（`server.ts:2582-2735` + `2737-2890`）：
 *   · `GET /provider`：`{providers[], activeProviderId, configFile, runningBaseUrl, runningModel,
 *     envOverride[], userConfigEmpty, projectDotenv}`——**密钥只写不读**，每条只给
 *     `apiKeySet` + 尾四位 `apiKeyHint`；
 *   · `POST /provider`：整条草稿（`{id?, name, baseUrl, apiKey?, enabled, models[], model?,
 *     contextWindowTokens?}`）或 `{op:'activate'|'remove', id}`；**模型清单整表替换**；
 *   · `POST /provider/test`：`{id}`（测已存那条）或 `{baseUrl, apiKey?}`（测还没保存的草稿），
 *     回**分解**报告（清单/补全/视觉/耗时/原话，`core/src/llm/probe.ts:58-79`）。
 *
 * 草稿态是这页的关键（旧页面同款）：右栏所有编辑先落在草稿，点「保存」才整条发上去——
 * 中途各存各的会留下半截状态。密钥**留空 = 不改动**（草稿绝不回填服务端没给的明文）。
 *
 * 全部不碰 DOM；编排函数只依赖可注入的 `SettingsApi`，失败路径可直接单测。
 */
import type { ModelGroup } from '../lib/types.ts'

import { asRecord, asString, errorMessage, type SettingsApi } from './api.ts'

/** 一条提供方的草稿（面板编辑的唯一形态）。 */
export interface ProviderModelDraft {
  name: string
  contextWindowTokens: string
  enabled: boolean
}

export interface ProviderDraft {
  /** 有 id = 改已存那条；没有 = 新增。 */
  id?: string
  name: string
  baseUrl: string
  /** **只在用户真打了字时非空**；空 = 保存时不动服务端那把（绝不回填明文）。 */
  apiKey: string
  enabled: boolean
  models: ProviderModelDraft[]
  /** 提供方级默认型号/窗口（旧页面整条发，草稿里不编辑但原样带回去，避免被「保存」抹掉）。 */
  model: string
  contextWindowTokens: string
  apiKeySet: boolean
  apiKeyHint: string
}

export interface ProviderEntry {
  id: string
  name: string
  baseUrl: string
  model: string
  contextWindowTokens: string
  models: ProviderModelDraft[]
  enabled: boolean
  apiKeySet: boolean
  apiKeyHint: string
}

export interface ProviderCatalog {
  providers: ProviderEntry[]
  activeProviderId: string
  configFile: string
  runningBaseUrl: string
  runningModel: string
  envOverride: string[]
  userConfigEmpty: boolean
  projectDotenv: boolean
}

/** `POST /provider/test` 的分解报告（字段逐条对 `ProviderProbeReport`）。 */
export interface ProviderTestReport {
  ok?: boolean
  baseUrl?: string
  ms?: number
  models?: string[]
  modelsOk?: boolean
  completionOk?: boolean
  probedModel?: string
  visionTested?: boolean
  visionAnswer?: string
  visionGroundTruth?: string
  errors?: string[]
}

export function blankProviderDraft(): ProviderDraft {
  return {
    name: '',
    baseUrl: '',
    apiKey: '',
    enabled: true,
    models: [],
    model: '',
    contextWindowTokens: '',
    apiKeySet: false,
    apiKeyHint: '',
  }
}

/** 已存提供方 → 草稿：**密钥字段留空**（留空 = 不改动，绝不回填）。 */
export function providerDraftOf(entry: ProviderEntry): ProviderDraft {
  return {
    id: entry.id,
    name: entry.name,
    baseUrl: entry.baseUrl,
    apiKey: '',
    enabled: entry.enabled !== false,
    models: entry.models.map((model) => ({
      name: model.name,
      contextWindowTokens: model.contextWindowTokens,
      enabled: model.enabled !== false,
    })),
    model: entry.model,
    contextWindowTokens: entry.contextWindowTokens,
    apiKeySet: entry.apiKeySet,
    apiKeyHint: entry.apiKeyHint,
  }
}

function parseProviderModels(raw: unknown): ProviderModelDraft[] {
  if (!Array.isArray(raw)) return []
  const models: ProviderModelDraft[] = []
  for (const item of raw) {
    const record = asRecord(item)
    if (record === null) continue
    const name = asString(record.name).trim()
    if (name === '') continue
    models.push({
      name,
      contextWindowTokens: asString(record.contextWindowTokens),
      enabled: record.enabled !== false,
    })
  }
  return models
}

function parseProviderEntry(raw: unknown): ProviderEntry | null {
  const record = asRecord(raw)
  if (record === null) return null
  const id = asString(record.id)
  if (id === '') return null
  return {
    id,
    name: asString(record.name, id),
    baseUrl: asString(record.baseUrl),
    model: asString(record.model),
    contextWindowTokens: asString(record.contextWindowTokens),
    models: parseProviderModels(record.models),
    enabled: record.enabled !== false,
    apiKeySet: record.apiKeySet === true,
    apiKeyHint: asString(record.apiKeyHint),
  }
}

/** `GET/POST /provider` 回执 → 目录。形状不认（缺 providers 数组）返回 null。 */
export function parseProviderCatalog(raw: unknown): ProviderCatalog | null {
  const record = asRecord(raw)
  if (record === null || !Array.isArray(record.providers)) return null
  const providers: ProviderEntry[] = []
  for (const item of record.providers) {
    const entry = parseProviderEntry(item)
    if (entry !== null) providers.push(entry)
  }
  return {
    providers,
    activeProviderId: asString(record.activeProviderId),
    configFile: asString(record.configFile),
    runningBaseUrl: asString(record.runningBaseUrl, '?'),
    runningModel: asString(record.runningModel, '?'),
    envOverride: Array.isArray(record.envOverride)
      ? record.envOverride.filter((item): item is string => typeof item === 'string')
      : [],
    userConfigEmpty: record.userConfigEmpty === true,
    projectDotenv: record.projectDotenv === true,
  }
}

export function parseProviderReport(raw: unknown): ProviderTestReport | null {
  const record = asRecord(raw)
  if (record === null) return null
  const report: ProviderTestReport = {}
  if (typeof record.ok === 'boolean') report.ok = record.ok
  if (typeof record.baseUrl === 'string') report.baseUrl = record.baseUrl
  if (typeof record.ms === 'number') report.ms = record.ms
  if (Array.isArray(record.models)) {
    report.models = record.models.filter((item): item is string => typeof item === 'string')
  }
  if (typeof record.modelsOk === 'boolean') report.modelsOk = record.modelsOk
  if (typeof record.completionOk === 'boolean') report.completionOk = record.completionOk
  if (typeof record.probedModel === 'string') report.probedModel = record.probedModel
  if (typeof record.visionTested === 'boolean') report.visionTested = record.visionTested
  if (typeof record.visionAnswer === 'string') report.visionAnswer = record.visionAnswer
  if (typeof record.visionGroundTruth === 'string') report.visionGroundTruth = record.visionGroundTruth
  if (Array.isArray(record.errors)) {
    report.errors = record.errors.filter((item): item is string => typeof item === 'string')
  }
  return report
}

/** 凭证事实（只写不读：这里只该出现「配没配 + 尾四位」）。 */
export function credentialText(apiKeySet: boolean, apiKeyHint: string): string {
  if (!apiKeySet) return '还没配凭证'
  return `已配置（尾四位 ${apiKeyHint === '' ? '????' : apiKeyHint}）`
}

/** 密钥输入框的占位语（旧 `renderProviderDetail` 的同款措辞）。 */
export function providerKeyPlaceholder(draft: ProviderDraft): string {
  if (!draft.apiKeySet) return '还没配'
  return `已配置（尾四位 ${draft.apiKeyHint === '' ? '????' : draft.apiKeyHint}）——留空不改动`
}

/** 连接来源如实说明（旧 `loadProviderForm` 的 `#pv-note`）。 */
export function providerConnectionNote(catalog: ProviderCatalog): string {
  const 来源 =
    catalog.envOverride.length > 0
      ? `当前连接来自环境变量（${catalog.envOverride.join('、')}）⇒ 网页改动对这几项无效`
      : catalog.providers.length === 0
        ? catalog.projectDotenv
          ? '当前连接来自项目 .env（用户配置是空的）——在这里存一条提供方，就会盖过它'
          : '还没有提供方，当前连接来自启动参数或别处'
        : '当前用列表里标着「当前」的那条'
  return `${来源}。优先级：环境变量 > 当前提供方 > 项目 .env；密钥只写不读（只显示配没配 + 尾四位）。`
}

/** 「当前进程在用」那行（旧 `#pv-running`）。 */
export function providerRunningText(catalog: ProviderCatalog): string {
  return `${catalog.runningBaseUrl} · ${catalog.runningModel}`
}

/** 进页时的选中态：优先当前那条，否则第一条；列表空则进新增态。 */
export function initialProviderView(catalog: ProviderCatalog | null): {
  selectedId: string | null
  draft: ProviderDraft
} {
  if (catalog === null || catalog.providers.length === 0) {
    return { selectedId: null, draft: blankProviderDraft() }
  }
  const active = catalog.providers.find((entry) => entry.id === catalog.activeProviderId)
  const selected = active ?? catalog.providers[0]
  if (selected === undefined) return { selectedId: null, draft: blankProviderDraft() }
  return { selectedId: selected.id, draft: providerDraftOf(selected) }
}

export type ProviderBodyResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string }

/**
 * 草稿 → 保存体。校验口径与 `POST /provider` 的服务端校验同一套（空地址 / 非 http(s) 都在这里先挡，
 * 省一次往返；但服务端的同名校验仍是权威——两边报同一句话）。
 */
export function providerSaveBody(draft: ProviderDraft): ProviderBodyResult {
  const baseUrl = draft.baseUrl.trim()
  if (baseUrl === '') return { ok: false, error: '接口地址必填' }
  if (!/^https?:\/\//.test(baseUrl)) return { ok: false, error: '接口地址必须以 http:// 或 https:// 开头' }
  const body: Record<string, unknown> = {
    name: draft.name.trim(),
    baseUrl,
    enabled: draft.enabled !== false,
    models: draft.models.map((model) => ({
      name: model.name,
      ...(model.contextWindowTokens !== '' ? { contextWindowTokens: model.contextWindowTokens } : {}),
      ...(model.enabled === false ? { enabled: false } : {}),
    })),
    model: draft.model,
  }
  if (draft.id !== undefined) body.id = draft.id
  if (draft.apiKey !== '') body.apiKey = draft.apiKey
  if (draft.contextWindowTokens !== '') body.contextWindowTokens = draft.contextWindowTokens
  return { ok: true, body }
}

/** 草稿 → 测连通体：已存那条测 `{id}`（服务端用存着的地址/密钥）；新增态测还没保存的地址+密钥。 */
export function providerTestBody(draft: ProviderDraft): ProviderBodyResult {
  if (draft.id !== undefined) return { ok: true, body: { id: draft.id } }
  const baseUrl = draft.baseUrl.trim()
  if (baseUrl === '') return { ok: false, error: '先填接口地址再测' }
  const body: Record<string, unknown> = { baseUrl }
  if (draft.apiKey !== '') body.apiKey = draft.apiKey
  return { ok: true, body }
}

/** 分解报告 → 一行人话（旧 `pvTest` 的同款分段：清单 / 补全 / 视觉 / 耗时 / 原话）。 */
export function probeText(report: ProviderTestReport): string {
  const parts: string[] = []
  parts.push(report.modelsOk === true ? `清单 ${(report.models ?? []).length} 个` : '清单取不到')
  if (report.probedModel === undefined || report.probedModel === '') {
    parts.push('补全未测（没有可用的型号）')
  } else {
    parts.push(report.completionOk === true ? `补全通 ${report.probedModel}` : `补全不通 ${report.probedModel}`)
  }
  if (report.visionTested === true) {
    parts.push(
      report.visionAnswer !== undefined && report.visionAnswer !== ''
        ? `视觉：「${report.visionAnswer}」/ 真值「${report.visionGroundTruth ?? ''}」`
        : '视觉：没答上来',
    )
  }
  parts.push(`${report.ms === undefined ? '?' : report.ms}ms`)
  if ((report.errors ?? []).length > 0) parts.push(`原话：${(report.errors ?? []).join('；')}`)
  return `${report.ok === true ? '通：' : '不通：'}${parts.join(' · ')}`
}

export interface ProviderLoadResult {
  catalog: ProviderCatalog | null
  error: string | null
}

/** 拉一次目录（打开面板 / 点刷新 / 保存后回执不认时都走它）。 */
export async function loadProviderCatalog(api: SettingsApi): Promise<ProviderLoadResult> {
  try {
    const catalog = parseProviderCatalog(await api.loadProvider())
    if (catalog === null) return { catalog: null, error: '读不到提供方配置：回执里没有 providers 数组' }
    return { catalog, error: null }
  } catch (error) {
    return { catalog: null, error: `读不到提供方配置：${errorMessage(error)}` }
  }
}

export interface ProviderOpResult extends ProviderLoadResult {
  /** 面板内回执（成功/失败都是人话；失败**不静默**）。 */
  notice: string | null
}

/** 保存草稿：整条发上去，成功用服务端回执（它已经是 masked 后的新目录），失败如实转出。 */
export async function saveProviderDraft(api: SettingsApi, draft: ProviderDraft): Promise<ProviderOpResult> {
  const built = providerSaveBody(draft)
  if (!built.ok) return { catalog: null, error: null, notice: built.error }
  try {
    const catalog = parseProviderCatalog(await api.saveProvider(built.body))
    const 成功 = draft.id !== undefined ? '提供方已更新' : '提供方已保存'
    if (catalog === null) {
      const reloaded = await loadProviderCatalog(api)
      return {
        catalog: reloaded.catalog,
        error: reloaded.error,
        notice: reloaded.error === null ? `${成功}（立刻生效：下一轮就用新连接）` : null,
      }
    }
    return { catalog, error: null, notice: `${成功}（立刻生效：下一轮就用新连接）` }
  } catch (error) {
    return { catalog: null, error: null, notice: `没存上：${errorMessage(error)}` }
  }
}

/** 设为当前（`POST /provider {op:'activate'}`）：服务端回整份新目录。 */
export async function activateProvider(api: SettingsApi, id: string, name: string): Promise<ProviderOpResult> {
  try {
    const catalog = parseProviderCatalog(await api.saveProvider({ op: 'activate', id }))
    if (catalog === null) {
      const reloaded = await loadProviderCatalog(api)
      return {
        catalog: reloaded.catalog,
        error: reloaded.error,
        notice: reloaded.error === null ? `已切到「${name}」（立刻生效：下一轮就用新连接）` : null,
      }
    }
    return { catalog, error: null, notice: `已切到「${name}」（立刻生效：下一轮就用新连接）` }
  } catch (error) {
    return { catalog: null, error: null, notice: `没切上：${errorMessage(error)}` }
  }
}

export interface ProviderTestResult {
  text: string | null
  ok: boolean
  notice: string | null
}

/** 删除一条提供方（`POST /provider {op:'remove', id}`）：服务端回整份新目录。 */
export async function removeProvider(api: SettingsApi, id: string, name: string): Promise<ProviderOpResult> {
  try {
    const catalog = parseProviderCatalog(await api.saveProvider({ op: 'remove', id }))
    if (catalog === null) {
      const reloaded = await loadProviderCatalog(api)
      return {
        catalog: reloaded.catalog,
        error: reloaded.error,
        notice: reloaded.error === null ? `已删除「${name}」` : null,
      }
    }
    return { catalog, error: null, notice: `已删除「${name}」` }
  } catch (error) {
    return { catalog: null, error: null, notice: `没删成：${errorMessage(error)}` }
  }
}

/** 测连通：结果**分解显示**（只列得出模型不算通）+ 面板内回执。 */
export async function testProviderDraft(api: SettingsApi, draft: ProviderDraft): Promise<ProviderTestResult> {
  const built = providerTestBody(draft)
  if (!built.ok) return { text: null, ok: false, notice: built.error }
  try {
    const report = parseProviderReport(await api.testProvider(built.body))
    if (report === null) return { text: null, ok: false, notice: '测不了：测试回执形状不认' }
    const text = probeText(report)
    const ok = report.ok === true
    const notice = ok
      ? `测试通：${report.baseUrl ?? draft.baseUrl}`
      : `测试不通：${(report.errors ?? [])[0] ?? '上游没给出原因'}`
    return { text, ok, notice }
  } catch (error) {
    return { text: null, ok: false, notice: `测不了：${errorMessage(error)}` }
  }
}

/** 目录现状（按提供方分组的 `/models` 结果）→ 一行摘要；取不到时如实说，不画空表。 */
export function providerCatalogNote(groups: readonly ModelGroup[], providerCount: number): string {
  if (groups.length === 0) {
    return providerCount === 0
      ? '还没有提供方：模型目录为空。先在上面存一条提供方，目录才有内容。'
      : '模型目录取不到：GET /models 没有回任何分组（请求失败或没有可用提供方）。'
  }
  const 总数 = groups.reduce((sum, group) => sum + group.models.length, 0)
  return `目录里有 ${groups.length} 组、${总数} 个模型；失败原因逐组标在下面。`
}
