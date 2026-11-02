/**
 * 设置面板的**数据面**（`spec/web-frontend.md` 第 6 步）：四条端点全部走既有 HTTP 薄层，
 * 不另碰 `fetch`、不另拼错误文案。
 *
 * 端点字面量（逐条对旧页面 `page.js` 的 `fetch` 调用）：
 *   · `GET  /plugin-ui`  → `page.js:215`（`loadPluginRows`）
 *   · `POST /plugin-ui`  → `page.js:222`（`setPluginValue`，`{id, value}`）
 *   · `GET  /provider`   → `page.js:2944/4183`（`loadProviderForm`）
 *   · `POST /provider`   → `page.js:4202`（`pvPost`：草稿保存 / activate / remove）
 *   · `POST /provider/test` → `page.js:4255`（`pvTest`）
 *   · `POST /session-model` → 默认模型（旧页面的「保存为默认」发的是 `POST /settings {models:{default}}`，
 *     但**当前服务端 `/settings` 白名单只有六个 ui 键**（`server.ts:3601-3665`），那条路存不上；
 *     按服务端为准改用真正会存默认的 `/session-model`（`server.ts:2020-2037`）。
 *
 * `SettingsApi` 做成接口：编排函数（`plugin.ts` / `provider.ts` / `model.ts`）只依赖它，
 * 判据可以注入假 api 覆盖「失败提示」「POST 后重拉」两条最容易漂的路径，不需要 jsdom。
 */
import { getJson, postJson } from '../lib/api.ts'

export interface SettingsApi {
  loadPluginRows(): Promise<unknown>
  setPluginValue(id: string, value: unknown): Promise<unknown>
  loadProvider(): Promise<unknown>
  saveProvider(body: Record<string, unknown>): Promise<unknown>
  testProvider(body: Record<string, unknown>): Promise<unknown>
  setDefaultModel(model: string): Promise<unknown>
}

/** 真实现：同源凭据 + 非 2xx 抛服务端原话（`lib/api.ts` 的既有口径）。 */
export const settingsApi: SettingsApi = {
  loadPluginRows: () => getJson<unknown>('/plugin-ui'),
  setPluginValue: (id: string, value: unknown) => postJson<unknown>('/plugin-ui', { id, value }),
  loadProvider: () => getJson<unknown>('/provider'),
  saveProvider: (body: Record<string, unknown>) => postJson<unknown>('/provider', body),
  testProvider: (body: Record<string, unknown>) => postJson<unknown>('/provider/test', body),
  setDefaultModel: (model: string) => postJson<unknown>('/session-model', { model }),
}

/** 错误 → 人话：`ApiError.message` 就是服务端 `{error}` 原文（`lib/api.ts` 保证），别在这里吞掉它。 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `JSON.parse` 之外唯一允许的「回执形状」入口：不是对象就 null（调用方如实报「回执不认」）。 */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** 宽松读字符串字段：服务端字段缺失/类型漂移时只影响该字段的显示，不把整页打成错误。 */
export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}
