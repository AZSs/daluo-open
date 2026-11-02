/**
 * 队列动作载荷（`composer/queue-ops.ts`）判据：面板上每一下点击对应 `POST /queue` 的哪一条 body。
 *
 * 口径（旧 `page.js:4997-5016`）：**不乐观更新**——这里只钉「要做什么」的载荷，
 * 真正的 `pending` 由服务端回、`store.queueOp` 回填。字段名必须是服务端认的 `content`
 *（`server.ts:1732-1735`；`lib/types.ts` 的 `text` 是错的投影）。
 */
import { describe, expect, it } from 'vitest'

import {
  flippedPlacement,
  queueAddOp,
  queueCountText,
  queueEditCommit,
  queueRemoveOp,
  queueSteerOp,
  togglePlacementOp,
} from '../../src/composer/queue-ops.ts'
import type { QueuedInput } from '../../src/composer/types.ts'

const 排队项: QueuedInput = { id: 'a1', content: '这一回合之后再做', placement: 'queued' }
const 插话项: QueuedInput = { id: 'b2', content: '立刻改方向', placement: 'steering' }

describe('flippedPlacement', () => {
  it('queued ⇄ steering 两档互为另一档', () => {
    expect(flippedPlacement('queued')).toBe('steering')
    expect(flippedPlacement('steering')).toBe('queued')
  })
})

describe('queueAddOp（运行中发送 / 插话）', () => {
  it('服务端认的字段是 content（不是 text）', () => {
    expect(queueAddOp('你好', 'queued')).toEqual({ op: 'add', content: '你好', placement: 'queued' })
    expect(queueAddOp('插一句', 'steering')).toEqual({ op: 'add', content: '插一句', placement: 'steering' })
  })
})

describe('删除 / 切档', () => {
  it('删除只带 id', () => {
    expect(queueRemoveOp('a1')).toEqual({ op: 'remove', id: 'a1' })
  })

  it('切档带 id 与目标档位', () => {
    expect(queueSteerOp('a1', 'steering')).toEqual({ op: 'steer', id: 'a1', placement: 'steering' })
  })

  it('切档按钮的载荷由当前档位决定（总是切到另一档）', () => {
    expect(togglePlacementOp(排队项)).toEqual({ op: 'steer', id: 'a1', placement: 'steering' })
    expect(togglePlacementOp(插话项)).toEqual({ op: 'steer', id: 'b2', placement: 'queued' })
  })
})

describe('行内编辑提交', () => {
  it('内容变了才发编辑载荷，且去掉两端空白', () => {
    expect(queueEditCommit(排队项, '  改成这句  ')).toEqual({ op: 'edit', id: 'a1', content: '改成这句' })
  })

  it('内容没变不发（避免一次空写日志）', () => {
    expect(queueEditCommit(排队项, 排队项.content)).toBeNull()
    expect(queueEditCommit(排队项, `  ${排队项.content}  `)).toBeNull()
  })

  it('空内容不发（core 也会拒空内容）', () => {
    expect(queueEditCommit(排队项, '')).toBeNull()
    expect(queueEditCommit(排队项, '   \n ')).toBeNull()
  })
})

describe('dock 头部计数', () => {
  it('计数文案逐字照旧页', () => {
    expect(queueCountText(1)).toBe('待发 1 条')
    expect(queueCountText(3)).toBe('待发 3 条')
  })
})
