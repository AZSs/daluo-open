import { describe, expect, it } from 'vitest'

/**
 * 皮肤插件的客户端组件（`fixtures/plugins/dsh-skin-client/client.js`）**渲染期**判据。
 *
 * 背景（2026-11-27 真机）：皮肤分区组件用了 `提示 / set提示`，但状态没声明——
 * 打开「设置 → 皮肤」时 `提示 === null` 当场 ReferenceError，React 整棵树卸载；
 * 插件挂在 `body` 上的壁纸还在，于是用户看到的是一张壁纸、界面全没了。
 *
 * 这里用**假 React**直接渲染那个组件：不碰 DOM、不碰网络，只证明「它渲染得下去」。
 * 这类缺陷之前的判据都抓不到——纯函数测试不 import 客户端模块，语法检查也查不出未声明标识符。
 */
async function 渲染皮肤分区(): Promise<{ 树: unknown }> {
  const 模块 = await import('../../../fixtures/plugins/dsh-skin-client/client.js')
  const 元素: unknown[] = []
  const React = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]): unknown => {
      const 节点 = { type, props, children }
      元素.push(节点)
      return 节点
    },
    useState: (初值: unknown): [unknown, (值: unknown) => void] => [
      typeof 初值 === 'function' ? (初值 as () => unknown)() : 初值,
      () => undefined,
    ],
    useEffect: (): void => undefined,
  }

  let 组件: (() => unknown) | null = null
  await 模块.default.apply(
    {
      slots: {
        register: (_配置: unknown, 渲染: () => unknown): (() => void) => {
          组件 = 渲染
          return () => undefined
        },
      },
      React,
      logger: { warn: (): void => undefined },
    },
    undefined,
  )
  expect(组件, '插件没有注册皮肤分区组件').not.toBeNull()
  const 树 = (组件 as unknown as () => unknown)()
  return { 树, 元素 } as { 树: unknown }
}

describe('皮肤插件：设置分区组件能渲染', () => {
  it('★ 渲染不抛错，且确实画出了「皮肤」标题（未声明状态 ⇒ 当场红）', async () => {
    const 结果 = await 渲染皮肤分区().catch((error: unknown) => {
      throw new Error(`皮肤分区渲染失败：${error instanceof Error ? error.message : String(error)}`)
    })
    expect(JSON.stringify(结果.树)).toContain('皮肤')
  })
})
