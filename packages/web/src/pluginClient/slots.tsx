/**
 * 槽位渲染（`spec/plugin-client.md`）：客户端插件注册的组件画在这里。
 *
 * 只做两件事：订阅注册表（任一插件注册/注销 ⇒ 重渲染）+ 按 order 渲染。
 * 没有条目时**什么都不画**（不铺空壳——与插件行/插件页的空态口径一致）。
 */
import { useSyncExternalStore, type ComponentType } from 'react'

import { 全局槽位注册表 } from './registry.ts'

/** 页面提供的槽位名（唯一来源；插件注册不认识的槽位名时不会显示，运行时日志会提示）。 */
export const 页面槽位 = {
  /** 输入卡上方（草稿区之外的插件展示位）。 */
  输入卡Dock: 'conversation.composer.dock',
  /** 设置页分区：条目要带 `title`（左侧导航文案），组件画在设置内容区。 */
  设置分区: 'settings.section',
} as const

/** 渲染一个槽位。`name` 取 `页面槽位` 里的常量（或运行时已知的第三方槽位名）。 */
export function PluginSlot({ name }: { readonly name: string }) {
  const version = useSyncExternalStore(全局槽位注册表.subscribe, 全局槽位注册表.getVersion)
  const 条目s = 全局槽位注册表.componentsOf(name)
  if (条目s.length === 0) return null
  return (
    <div className="plugin-slot" data-slot={name} data-version={version}>
      {条目s.map((entry) => {
        const Component = entry.Component as ComponentType
        return (
          <div key={`${entry.pluginId}/${entry.id}`} className="plugin-slot-item" data-plugin={entry.pluginId}>
            <Component />
          </div>
        )
      })}
    </div>
  )
}
