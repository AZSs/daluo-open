/**
 * 页面外壳与插件 UI 面板（拆 `server.ts` 第 20 刀）：`GET /` 与 `GET|POST /plugin-ui`。
 *
 * **搬运动机**：载体里剩下的三块是「端点表 / 会话生命周期 / 工具装配」，而这三条路由
 * 既不属于会话也不属于工具——它们只读**按根缓存的决策点装配**，是纯粹的「页面面」。
 *
 * **三条纪律**：
 * 1. **同一份装配**：`/` 首屏注入的脚本清单与 `/plugin-ui` 的插件行读的是**同一次**按根缓存
 *    （spec/plugin-ui.md 决策 5）。分两份就是静默漂移：页面上有插件、面板里没有。
 * 2. `/plugin-ui` 先 `buildTools()` 再 `decisionFor(probe, tools)`：诊断 probe 决定装配里有没有
 *    插件那一条，跳过它 ⇒ 面板永远空，而且看起来像「一个插件都没装」（最难查的那类）。
 * 3. 插件自己的 `set` 抛错要**如实转出原因**（400 + message），不当成功、也不吞成 500。
 */
import { PluginUiNotFoundError, PluginUiValueError } from '@daluo/core'
import type { DecisionAssembly } from '@daluo/core'
import type { DiagnosticsProbeFn } from '@daluo/core/internal'
import type { Tool } from '@daluo/core'
import { json, NOSNIFF } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { webShell, type WebRoutesDeps } from './web.ts'

export interface UiRoutesDeps {
  /** 按根缓存的决策点装配（`/` 与 `/plugin-ui` **共用这一份**）。 */
  readonly assembly: () => Promise<DecisionAssembly>
  /** 内建页外壳的其余注入位（CSP / 主题 / web dist / 版本），原样转给 `webShell()`。 */
  readonly shell: Omit<WebRoutesDeps, 'assembly'>
  /** 插件行读写前先建/复用工具装配：诊断 probe 决定装配里有没有插件那一条。 */
  readonly buildTools: () => Promise<{ readonly tools: readonly Tool[]; readonly probe?: DiagnosticsProbeFn }>
  readonly decisionFor: (
    probe: DiagnosticsProbeFn | undefined,
    builtinTools: readonly Tool[],
  ) => Promise<DecisionAssembly>
}

export function uiRoutes(deps: UiRoutesDeps): RouteDef[] {
  return [
    {
      method: 'GET',
      path: '/',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`。
      // P6：这个位置由 React 前端（Vite 产物）占据——注入、CSP、`no-store` 都在 `web.ts` 的 `webShell()`，
      // 载体只留这一行（旧页 `page.js` 已删，不再有第二条页面路径）。
      auth: 'any',
      run: async () => webShell({ ...deps.shell, assembly: deps.assembly }),
    },
    {
      method: 'GET',
      path: '/plugin-ui',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const { probe } = await deps.buildTools() // 先建/复用工具装配：诊断 probe 决定了装配里有没有那一条
        const asm = await deps.decisionFor(probe, (await deps.buildTools()).tools)
        try {
          return json(200, { rows: asm.ui.list() }, NOSNIFF)
        } catch (error) {
          return json(500, { error: `插件行读不出来：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
    {
      method: 'POST',
      path: '/plugin-ui',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        const raw = await request.text()
        if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
        let body: unknown
        try { body = JSON.parse(raw) } catch { return json(400, { error: 'body 非 JSON', code: 'bad-request' }) }
        const patch = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
        if (typeof patch.id !== 'string' || patch.id === '') return json(400, { error: '缺 id', code: 'bad-request' })
        if (!('value' in patch)) return json(400, { error: '缺 value', code: 'bad-request' })
        const { probe } = await deps.buildTools()
        const asm = await deps.decisionFor(probe, (await deps.buildTools()).tools)
        try {
          const value = await asm.ui.set(patch.id, patch.value)
          return json(200, { id: patch.id, value }, NOSNIFF)
        } catch (error) {
          if (error instanceof PluginUiNotFoundError) return json(404, { error: error.message })
          if (error instanceof PluginUiValueError) return json(400, { error: error.message, code: 'bad-request' })
          // 插件自己的 set 抛了：如实转出原因，不当成功（spec/plugin-ui.md 决策 5）
          return json(400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      // 客户端插件清单（`spec/plugin-client.md`）：内建页面启动时拿它决定动态 import 哪些同源 ESM。
      // 与 `/plugin-ui` 一样读**同一份按根缓存装配**；装配失败如实回 500（页面运行时会把原因写进控制台，
      // 不静默当成「没有插件」——那会让「插件坏了」看起来像「没装插件」）。
      method: 'GET',
      path: '/plugin-client/manifest',
      auth: 'any',
      run: async () => {
        try {
          const { probe } = await deps.buildTools()
          const asm = await deps.decisionFor(probe, (await deps.buildTools()).tools)
          return json(200, { modules: asm.page.listClientModules() }, NOSNIFF)
        } catch (error) {
          return json(500, { error: `客户端插件清单读不出来：${error instanceof Error ? error.message : String(error)}` })
        }
      },
    },
  ]
}
