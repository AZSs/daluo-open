import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import * as ts from 'typescript'

import {
  ChannelRouter,
  DedupeWindow,
  SerialQueues,
  chatKeyOf,
  type BindingStore,
  type ChannelAdapter,
  type ChannelBinding,
  type ChannelInbound,
} from '../src/index.ts'

/** 渠道契约首片（spec/channel.md，V-05）。 */

const 包根 = fileURLToPath(new URL('..', import.meta.url))
const TS = '2026-11-29T00:00:00.000Z'

function 入站(覆盖: Partial<ChannelInbound> = {}): ChannelInbound {
  return {
    channel: 'fake',
    conversationId: 'c1',
    conversationType: 'direct',
    senderId: 'u1',
    text: '你好',
    receivedAt: TS,
    ...覆盖,
  }
}

/** 内存版 BindingStore（真实现是 POPO 的 state.ts，这里只要契约）。 */
function 内存绑定(): { store: BindingStore; 表: Map<string, ChannelBinding> } {
  const 表 = new Map<string, ChannelBinding>()
  return {
    表,
    store: {
      get: (key) => 表.get(key),
      put: (key, binding) => {
        表.set(key, binding)
      },
    },
  }
}

describe('渠道契约（@daluo/channel）', () => {
  it('[AC-1] 零运行时依赖：除 node: 外不 import 任何包，package.json 无依赖声明', () => {
    const 清单 = JSON.parse(readFileSync(join(包根, 'package.json'), 'utf8')) as Record<string, unknown>
    for (const 段 of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(清单[段] ?? {}, `package.json 的 ${段} 必须为空`).toEqual({})
    }

    // **AST 扫描**（不用正则）：ImportDeclaration / ExportDeclaration / import() / require() 四类说明符。
    // 多行 import、注释里的字样都不会漏判/误判（正则版本被对抗审查点名太弱）。
    const 收集 = (文本: string, 文件名: string): string[] => {
      const 源 = ts.createSourceFile(文件名, 文本, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
      const 出: string[] = []
      const 走 = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
          const 说明 = node.moduleSpecifier
          if (说明 !== undefined && ts.isStringLiteral(说明)) 出.push(说明.text)
        }
        if (ts.isCallExpression(node)) {
          const 被调 = node.expression
          const 动态 = 被调.kind === ts.SyntaxKind.ImportKeyword
          const require = ts.isIdentifier(被调) && 被调.text === 'require'
          const 首参 = node.arguments[0]
          if ((动态 || require) && 首参 !== undefined && ts.isStringLiteral(首参)) 出.push(首参.text)
        }
        ts.forEachChild(node, 走)
      }
      走(源)
      return 出
    }
    // 扫描器自证：多行 import / 动态 import / require 都必须被抓到（否则闸是空集上的真命题）
    const 自证 = 收集(
      ["import {", "  a,", "  b,", "} from '@daluo/core'", "const 文件 = await import('node:fs')", "const z = require('zod')"].join('\n'),
      '自证样本.ts',
    )
    expect(自证.sort()).toEqual(['@daluo/core', 'node:fs', 'zod'])

    const 走目录 = (目录: string): string[] =>
      readdirSync(目录, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? 走目录(join(目录, e.name)) : e.name.endsWith('.ts') ? [join(目录, e.name)] : [],
      )
    const 说明符 = 走目录(join(包根, 'src')).flatMap((文件) => 收集(readFileSync(文件, 'utf8'), 文件))
    const 裸 = 说明符.filter((s) => !s.startsWith('.') && !s.startsWith('/'))
    expect(裸.filter((s) => !s.startsWith('node:')), '除 node: 外零运行时依赖').toEqual([])
    expect(裸.some((s) => s.startsWith('@daluo/')), '不许 import 仓内的 @daluo/*').toBe(false)
  })

  it('[AC-2] 假渠道端到端：入站→稳定会话文件→跑一轮→回复原会话；同 messageId 只跑一次', async () => {
    // 去重原语：容量、单次、无 id 不去重
    const 窗口 = new DedupeWindow(2)
    expect(窗口.seen('a'), '第一次见').toBe(false)
    expect(窗口.seen('a'), '再见').toBe(true)
    expect(窗口.seen(undefined), '无 id ⇒ 不去重').toBe(false)
    窗口.seen('b')
    窗口.seen('c') // 淘汰 a
    expect(窗口.seen('a'), '超出容量后最早那条被淘汰').toBe(false)

    const adapter = { name: 'fake', send: vi.fn(async () => undefined) } satisfies ChannelAdapter
    const { store, 表 } = 内存绑定()
    const 跑过: { sessionFile: string; text: string }[] = []
    const router = new ChannelRouter({
      adapter,
      bindings: store,
      sessionFileFor: (_inbound, key) => `${key}.jsonl`,
      now: () => TS,
      run: async (input) => {
        跑过.push({ sessionFile: input.sessionFile, text: input.text })
        return { reply: `回显:${input.text}` }
      },
    })

    const 首条 = 入站({ messageId: 'm-1' })
    expect(await router.dispatch(首条)).toBe('ok')
    expect(跑过).toEqual([{ sessionFile: chatKeyOf('direct', 'c1') + '.jsonl', text: '你好' }])
    expect(adapter.send).toHaveBeenCalledWith({ conversationId: 'c1', text: '回显:你好' })
    expect(表.get('direct:c1')).toEqual({ sessionFile: 'direct:c1.jsonl', lastUsedAt: TS })

    // 同一 messageId 重复投递：只跑一次（回复也不重发）
    expect(await router.dispatch(首条)).toBe('duplicate')
    expect(跑过).toHaveLength(1)
    expect(adapter.send).toHaveBeenCalledTimes(1)

    // 同会话的新消息：复用同一个会话文件
    expect(await router.dispatch(入站({ messageId: 'm-2', text: '继续' }))).toBe('ok')
    expect(跑过[1]!.sessionFile).toBe('direct:c1.jsonl')

    // 平台不给 messageId ⇒ 不去重（两条都跑）
    await router.dispatch(入站({ text: '无 id 一' }))
    await router.dispatch(入站({ text: '无 id 二' }))
    expect(跑过.map((x) => x.text)).toEqual(['你好', '继续', '无 id 一', '无 id 二'])

    // **在飞去重**：慢回合还没跑完时同 messageId 再投 ⇒ 立刻 duplicate，不排到后面再跑一次
    let 放行慢!: () => void
    const 慢 = new Promise<void>((resolve) => {
      放行慢 = resolve
    })
    const 慢跑 = vi.fn(async () => {
      await 慢
      return { reply: 'ok' }
    })
    const 慢router = new ChannelRouter({
      adapter: { name: 'fake', send: async () => undefined },
      bindings: 内存绑定().store,
      run: 慢跑,
    })
    const 在飞 = 慢router.dispatch(入站({ messageId: 'm-inflight' }))
    await vi.waitFor(() => expect(慢跑).toHaveBeenCalledTimes(1))
    expect(await 慢router.dispatch(入站({ messageId: 'm-inflight' })), '在飞期间重复投递也判重').toBe('duplicate')
    expect(慢跑).toHaveBeenCalledTimes(1)
    放行慢()
    await 在飞

    // **缺省会话文件名**：不给 sessionFileFor 时，同 key 两条消息得到同一个稳定文件
    const 文件名s: string[] = []
    const 文件router = new ChannelRouter({
      adapter: { name: 'fake', send: async () => undefined },
      bindings: 内存绑定().store,
      run: async (input) => {
        文件名s.push(input.sessionFile)
        return { reply: 'ok' }
      },
    })
    await 文件router.dispatch(入站({ conversationId: 'c9' }))
    await 文件router.dispatch(入站({ conversationId: 'c9' }))
    expect(文件名s, '缺省文件名确定性（同 key 同 basename）').toEqual(['fake-direct-c9.jsonl', 'fake-direct-c9.jsonl'])

    // **keyOf 注入**：平台保留自己的键格式（POPO 的 1:chatId / 3:chatId）
    const 键s: string[] = []
    const 键router = new ChannelRouter({
      adapter: { name: 'fake', send: async () => undefined },
      keyOf: (i) => `${i.conversationType === 'group' ? 3 : 1}:${i.conversationId}`,
      bindings: {
        get: (key) => {
          键s.push(`get:${key}`)
          return undefined
        },
        put: (key) => {
          键s.push(`put:${key}`)
        },
      },
      run: async () => ({ reply: 'ok' }),
    })
    await 键router.dispatch(入站({ conversationId: 'u@x' }))
    await 键router.dispatch(入站({ conversationType: 'group', conversationId: 'g1' }))
    expect(键s, '注入 keyOf ⇒ 绑定键保持 1:id / 3:id 形态').toEqual([
      'get:1:u@x',
      'put:1:u@x',
      'get:3:g1',
      'put:3:g1',
    ])
  })

  it('★ #112 处理失败可被平台重投；只有成功处理后同 messageId 才永久去重', async () => {
    let 绑定首写失败 = true
    let 绑定写次数 = 0
    const store: BindingStore = {
      get: () => undefined,
      put: () => {
        绑定写次数 += 1
        if (绑定首写失败) {
          绑定首写失败 = false
          throw new Error('binding write failed')
        }
      },
    }
    let 运行次数 = 0
    let 发送次数 = 0
    const adapter: ChannelAdapter = {
      name: 'fake',
      send: async () => {
        发送次数 += 1
        if (发送次数 === 1) throw new Error('reply send failed')
      },
    }
    const router = new ChannelRouter({
      adapter,
      bindings: store,
      run: async () => {
        运行次数 += 1
        if (运行次数 === 1) throw new Error('transient run failure')
        return { reply: 'ok' }
      },
    })
    const 消息 = 入站({ messageId: 'm-retry' })

    await expect(router.dispatch(消息)).rejects.toThrow('binding write failed')
    await expect(router.dispatch(消息)).rejects.toThrow('transient run failure')
    await expect(router.dispatch(消息)).rejects.toThrow('reply send failed')
    expect(await router.dispatch(消息)).toBe('ok')
    expect(运行次数, 'run 已成功、只是 send 失败 ⇒ 重投只重发，绝不重跑 run').toBe(2)
    expect(发送次数, '回复发送失败后重投会再发一次').toBe(2)
    expect(绑定写次数, 'send 重试不重新读改写绑定').toBe(3)

    // 成功处理之后才真正去重。
    expect(await router.dispatch(消息)).toBe('duplicate')
    expect(运行次数).toBe(2)
    expect(发送次数).toBe(2)
  })

  it('★ #112 复审：空串 messageId 不进出重发缓存（连续两条无 id 各跑各的）', async () => {
    let 运行 = 0
    let 发送 = 0
    const router = new ChannelRouter({
      adapter: {
        name: 'fake',
        send: async () => {
          发送 += 1
          if (发送 === 1) throw new Error('first send failed')
        },
      },
      bindings: 内存绑定().store,
      run: async (input) => {
        运行 += 1
        return { reply: `答:${input.text}` }
      },
    })
    await expect(router.dispatch(入站({ messageId: '', text: '第一条' }))).rejects.toThrow('first send failed')
    expect(await router.dispatch(入站({ messageId: '', text: '第二条' }))).toBe('ok')
    expect(运行, '空 id 不能命中上一条的回复缓存').toBe(2)
    expect(发送).toBe(2)
  })

  it('[AC-3] 同会话串行、不同会话并行；控制类消息不排队', async () => {
    function 门控路由器(): {
      router: ChannelRouter
      启动: string[]
      门: Map<string, () => void>
    } {
      const 启动: string[] = []
      const 门 = new Map<string, () => void>()
      const { store } = 内存绑定()
      const router = new ChannelRouter({
        adapter: { name: 'fake', send: async () => undefined },
        bindings: store,
        // 每个任务都挂在自己的门上：测试以此观察「谁真的开始了」
        run: async (input) => {
          启动.push(input.text)
          await new Promise<void>((resolve) => {
            门.set(input.text, resolve)
          })
          return { reply: 'ok' }
        },
      })
      return { router, 启动, 门 }
    }
    const 放行 = (门: Map<string, () => void>, text: string): void => {
      const 开 = 门.get(text)
      if (开 === undefined) throw new Error(`没有 ${text} 的门`)
      开()
    }

    // ① 同会话：第二条等第一条跑完才开始
    {
      const { router, 启动, 门 } = 门控路由器()
      const 一 = router.dispatch(入站({ conversationId: 'c1', text: 'A' }))
      const 二 = router.dispatch(入站({ conversationId: 'c1', text: 'B' }))
      await vi.waitFor(() => expect(启动).toEqual(['A']))
      expect(启动, '同会话第二条必须排队').toEqual(['A'])
      放行(门, 'A')
      await 一
      await vi.waitFor(() => expect(启动).toEqual(['A', 'B']))
      放行(门, 'B')
      await 二
    }

    // ② 不同会话：两条同时开始（互不排队）
    {
      const { router, 启动, 门 } = 门控路由器()
      const 一 = router.dispatch(入站({ conversationId: 'c1', text: 'A' }))
      const 二 = router.dispatch(入站({ conversationId: 'c2', text: 'B' }))
      await vi.waitFor(() => expect([...启动].sort()).toEqual(['A', 'B']))
      放行(门, 'A')
      放行(门, 'B')
      await Promise.all([一, 二])
    }

    // ③ 控制类：会话回合还挂着时也能立刻执行（不排队）
    {
      const { router, 启动, 门 } = 门控路由器()
      const 长任务 = router.dispatch(入站({ conversationId: 'c1', text: '长回合' }))
      await vi.waitFor(() => expect(启动).toEqual(['长回合']))
      const 控制 = router.dispatch(入站({ conversationId: 'c1', text: '/stop' }), { isControl: true })
      await vi.waitFor(() => expect(启动).toEqual(['长回合', '/stop']))
      放行(门, '/stop')
      await 控制 // 控制消息先完成，长回合仍挂着
      放行(门, '长回合')
      await 长任务
    }

    // ④ **已知边界（如实记，不修）**：isControl 是调用方信任边界，router 不校验；
    // 同一 messageId 先普通后 control ⇒ control 被去重窗口吞掉（不再执行）。
    {
      const 跑过: string[] = []
      const router = new ChannelRouter({
        adapter: { name: 'fake', send: async () => undefined },
        bindings: 内存绑定().store,
        run: async (input) => {
          跑过.push(input.text)
          return { reply: 'ok' }
        },
      })
      expect(await router.dispatch(入站({ messageId: 'm-ctl', text: '普通' }))).toBe('ok')
      expect(
        await router.dispatch(入站({ messageId: 'm-ctl', text: '/stop' }), { isControl: true }),
        '同 messageId 的 control 会被去重吞掉（已知边界）',
      ).toBe('duplicate')
      expect(跑过).toEqual(['普通'])
    }
  })
})

/** 原语自身的边界（不属于某条路由 AC，但被 router 的判据依赖）。 */
describe('原语边界（DedupeWindow / SerialQueues）', () => {
  it('DedupeWindow：空串不去重、非法容量抛错、淘汰后再来会再跑', () => {
    // forget 必须同步删 Set 与顺序表：只删 Set 会让同一 id 的重登记被顺序淘汰立刻误删（GitHub #112 复审）。
    const 撤 = new DedupeWindow(2)
    expect(撤.seen('a')).toBe(false)
    expect(撤.seen('b')).toBe(false)
    撤.forget('a')
    expect(撤.seen('a'), 'forget 后可以重新登记').toBe(false)
    expect(撤.seen('a'), '重新登记后必须真正判重').toBe(true)
    // 顺序同步：forget a 后顺序是 [b,a]，再来 c 淘汰 b；b 再来应能重新登记。
    撤.forget('a')
    撤.seen('c') // 顺序 [b,c]
    撤.seen('d') // 淘汰 b
    expect(撤.seen('b'), '被顺序淘汰后可以重来').toBe(false)
    expect(() => new DedupeWindow(0)).toThrow(/容量/)
    expect(() => new DedupeWindow(1.5)).toThrow(/容量/)
    expect(() => new DedupeWindow(Number.NaN)).toThrow(/容量/)

    const 窗口 = new DedupeWindow(2)
    expect(窗口.seen(''), '空串 = 没有有效 id').toBe(false)
    expect(窗口.seen(''), '空串仍不去重').toBe(false)
    expect(窗口.seen('a')).toBe(false)
    expect(窗口.seen('b')).toBe(false)
    窗口.seen('c') // 容量 2 ⇒ 淘汰 a
    expect(窗口.seen('a'), '淘汰后再来 ⇒ 当新消息（会再跑）').toBe(false)
  })

  it('SerialQueues：前一个抛错不阻断后一个；尾完成后 size 归零', async () => {
    const 队列 = new SerialQueues()
    const 序: string[] = []
    const 一 = 队列.run('k', async () => {
      序.push('一')
      throw new Error('boom')
    })
    const 二 = 队列.run('k', async () => {
      序.push('二')
      return 2
    })
    await expect(一).rejects.toThrow('boom')
    await expect(二).resolves.toBe(2)
    await vi.waitFor(() => expect(队列.size).toBe(0))
    expect(序).toEqual(['一', '二'])
  })
})
