import { describe, expect, it } from 'vitest'

import { Context, Service } from '../src/index.ts'
import type { Events } from '@daluo/cordis'

/**
 * 工程基座 smoke 测试。
 *
 * 目的：验证 @daluo/cordis vendor fork（改名 + @ts-nocheck 豁免）能被
 * @daluo/core 以 workspace 跨包引用、并在严格 tsconfig 下真正运行——
 * new Context / Service 子类 plugin / 事件 emit / dispose 全链路不炸。
 * 事件契约 SessionEvent 属后续 spec+tdd 阶段，这里只证明基座可用。
 */

declare module '@daluo/cordis' {
  interface Events {
    'smoke/tick'(message: string): void
  }
}

class Counter extends Service {
  value = 0

  constructor(ctx: Context) {
    super(ctx, 'smoke-counter')
  }

  next() {
    return ++this.value
  }
}

describe('daluo 基座 smoke', () => {
  it('Context 可构造、可 plugin Service、可释放', async () => {
    const root = new Context()

    await root.plugin(Counter)
    const counter = root.get('smoke-counter') as Counter
    expect(counter.next()).toBe(1)

    await root.fiber.dispose()
  })

  it('事件可订阅与触发（augmentation 后自定义事件名可用）', async () => {
    const root = new Context()
    const calls: string[] = []

    root.on('smoke/tick', (message) => {
      calls.push(message)
    })

    root.emit('smoke/tick', 'hello')
    expect(calls).toEqual(['hello'])

    await root.fiber.dispose()
  })
})
