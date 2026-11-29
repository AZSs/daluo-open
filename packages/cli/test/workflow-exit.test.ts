import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@daluo/core'
import { 直跑失败节点 } from '../src/workflow-exit.ts'

/** S11/D3：直跑退出码必须把 unverified 也算「未完成」（否则 CI 把零证据当成功）。 */

const end = (results: { nodeId: string; status: string }[]): SessionEvent =>
  ({ type: 'workflow/end', workflowId: 'w', results } as unknown as SessionEvent)

describe('直跑失败节点', () => {
  it('failed 与 unverified 都算未完成；completed/skipped 不算', () => {
    expect(直跑失败节点([
      end([
        { nodeId: 'a', status: 'failed' },
        { nodeId: 'b', status: 'unverified' },
        { nodeId: 'c', status: 'completed' },
        { nodeId: 'd', status: 'skipped' },
      ]),
    ])).toEqual(['a', 'b'])
  })

  it('只看最后一条 workflow/end（多次编排取最终态）', () => {
    expect(直跑失败节点([
      end([{ nodeId: 'old', status: 'failed' }]),
      end([{ nodeId: 'new', status: 'completed' }]),
    ])).toEqual([])
  })

  it('没有 workflow/end 或空结果 ⇒ []', () => {
    expect(直跑失败节点([])).toEqual([])
    expect(直跑失败节点([{ type: 'message/user' } as unknown as SessionEvent])).toEqual([])
  })
})
