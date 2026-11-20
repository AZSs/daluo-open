/**
 * 客户端插件运行时（`spec/plugin-client.md`）：页面启动后拉清单 → 动态 import 同源 ESM → `apply`。
 *
 * 契约（原生大罗客户端插件）：
 * ```js
 * // 插件浏览器半（同源 ESM，由 pluginPage.clientModule 登记）
 * export default {
 *   id: 'my-plugin',
 *   apply({ slots, React }) {
 *     return slots.register({ slot: 'conversation.composer.dock', id: 'badge' }, Badge)
 *   },
 * }
 * ```
 * - `React` 由宿主给（插件不自带 React，避免双实例）；`slots.register` 返回 disposer；
 * - 模块可以返回一个 dispose 函数（卸载时调）；失败**逐模块隔离**（一个坏插件不拖垮页面）；
 * - 只加载同源 ESM（CSP `script-src 'self'` 不变）；不做沙箱，不假装隔离（插件 = 安装即信任，
 *   与宿主侧插件同一信任域，见 spec 的信任论证）。
 *
 * 依赖注入（`fetchImpl` / `importModule` / `registry` / `React`）是为了判据离线跑。
 */
import * as React from 'react'

import { 全局槽位注册表, type 槽位注册表 } from './registry.ts'

/** 页面拉清单的端点（由 server `ui-routes.ts` 从同一份按根缓存装配生成）。 */
export const 清单默认地址 = '/plugin-client/manifest'

/** 清单里的一条（字段与 `PluginPageClientModule` 一致）。 */
export interface 客户端模块条目 {
  id: string
  src: string
}

/** 插件拿到的运行时上下文。 */
export interface 客户端插件上下文 {
  slots: {
    register(
      entry: { slot: string; id: string; order?: number; Component?: unknown; title?: string; forPlugin?: string },
      Component?: unknown,
    ): () => void
  }
  React: unknown
  logger: { debug(...args: unknown[]): void; warn(...args: unknown[]): void }
}

/** 客户端插件模块的默认导出形状。 */
export interface 客户端插件模块 {
  id: string
  apply(ctx: 客户端插件上下文): void | (() => void) | Promise<void | (() => void)>
}

export interface 启动结果 {
  已加载: string[]
  失败: Array<{ id: string; src: string; error: string }>
}

export interface 启动依赖 {
  /** 清单地址（缺省 `/plugin-client/manifest`）。 */
  manifestUrl?: string
  fetchImpl?: typeof fetch
  /** 动态 import（判据注入假的；生产用浏览器原生 import）。 */
  importModule?: (url: string) => Promise<unknown>
  registry?: 槽位注册表
  React?: unknown
}

/** 校验模块形状：`id` 非空 + `apply` 是函数；否则说明原因（不猜、不兼容别的东西）。 */
export function 模块问题(模块: unknown): string | undefined {
  if (typeof 模块 !== 'object' || 模块 === null) return '模块没有默认导出（应导出 { id, apply }）'
  const 记 = 模块 as Record<string, unknown>
  if (typeof 记.id !== 'string' || 记.id === '') return '模块缺 id'
  if (typeof 记.apply !== 'function') return '模块缺 apply 函数'
  return undefined
}

/**
 * 启动运行时：拉清单 → 逐个 import/apply。返回已加载与失败的清单（调用方据此打日志）。
 * 单个模块失败只记在 `失败` 里，**继续加载其余的**（一个坏插件不该让整个页面没有插件）。
 */
export async function 启动客户端插件(依赖: 启动依赖 = {}): Promise<启动结果> {
  const fetchImpl = 依赖.fetchImpl ?? fetch
  const importModule = 依赖.importModule ?? ((url: string): Promise<unknown> => import(/* @vite-ignore */ url))
  const registry = 依赖.registry ?? 全局槽位注册表
  const 结果: 启动结果 = { 已加载: [], 失败: [] }

  let 清单: unknown
  try {
    const response = await fetchImpl(依赖.manifestUrl ?? 清单默认地址, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`清单端点 HTTP ${String(response.status)}`)
    清单 = await response.json()
  } catch (error) {
    结果.失败.push({ id: '(manifest)', src: 依赖.manifestUrl ?? 清单默认地址, error: `清单端点不可用：${error instanceof Error ? error.message : String(error)}` })
    return 结果
  }
  const 模块s = (typeof 清单 === 'object' && 清单 !== null ? (清单 as Record<string, unknown>).modules : undefined)
  if (!Array.isArray(模块s)) {
    结果.失败.push({ id: '(manifest)', src: 依赖.manifestUrl ?? 清单默认地址, error: '清单里没有 modules 数组' })
    return 结果
  }

  for (const 原始 of 模块s) {
    const 条目 = 原始 as Partial<客户端模块条目> | null
    const id = typeof 条目?.id === 'string' ? 条目.id : ''
    const src = typeof 条目?.src === 'string' ? 条目.src : ''
    if (id === '' || src === '') {
      结果.失败.push({ id: id === '' ? '(unknown)' : id, src, error: '清单条目缺 id/src' })
      continue
    }
    try {
      const 导入 = await importModule(src)
      const 模块 = (typeof 导入 === 'object' && 导入 !== null && 'default' in (导入 as object) ? (导入 as { default: unknown }).default : 导入)
      const 问题 = 模块问题(模块)
      if (问题 !== undefined) throw new Error(问题)
      const 插件 = 模块 as 客户端插件模块
      const ctx: 客户端插件上下文 = {
        slots: {
          // 兼容两种写法：`register(entry, Component)` 与 `register({...entry, Component})`。
          register(entry, Component) {
            const 组件 = Component ?? (entry as { Component?: unknown }).Component
            return registry.register(插件.id, {
              slot: entry.slot,
              id: entry.id,
              ...(entry.order === undefined ? {} : { order: entry.order }),
              ...(typeof entry.title === 'string' ? { title: entry.title } : {}),
              ...(typeof entry.forPlugin === 'string' ? { forPlugin: entry.forPlugin } : {}),
              Component: 组件,
            })
          },
        },
        React: 依赖.React ?? React,
        logger: { debug: (...args) => console.debug('[client-plugin]', ...args), warn: (...args) => console.warn('[client-plugin]', ...args) },
      }
      await 插件.apply(ctx)
      结果.已加载.push(id)
    } catch (error) {
      结果.失败.push({ id, src, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return 结果
}
