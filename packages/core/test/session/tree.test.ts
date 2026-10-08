import { describe, expect, it } from 'vitest'

import { childrenOf, sessionTree } from '../../src/session/tree.ts'
import type { SessionLineage, SessionTreeNode } from '../../src/session/tree.ts'

/**
 * 会话树（spec: spec/session-tree.md 决策 1）——从各会话的 `forkedFrom` 出生记录**派生跨会话血缘树**。
 * 纯函数、无 IO；`listSessions` 负责枚举，本模块只负责「怎么连成树」。
 */

/** 拍平成 `file` 列表（深度优先，供断言「一个都没丢」）。 */
function flatten(nodes: readonly SessionTreeNode[]): string[] {
  const out: string[] = []
  const walk = (ns: readonly SessionTreeNode[]): void => {
    for (const n of ns) {
      out.push(n.file)
      walk(n.children)
    }
  }
  walk(nodes)
  return out
}

const lineage = (
  file: string,
  forkedFrom?: { sessionId: string; file: string; seq: number },
): SessionLineage => ({
  sessionId: file.replace(/\.jsonl$/, ''),
  file,
  ...(forkedFrom !== undefined ? { forkedFrom } : {}),
})

describe('sessionTree：跨会话血缘树（forkedFrom 派生）', () => {
  it('★ 三层树：根 → 两个 fork 子 → 其中之一又有子；children 归位正确', () => {
    const forest = sessionTree([
      lineage('s-root.jsonl'),
      lineage('s-a.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 3 }),
      lineage('s-b.jsonl', { sessionId: 's-a', file: 's-a.jsonl', seq: 2 }),
      lineage('s-c.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 5 }),
    ])
    expect(forest).toHaveLength(1)
    const root = forest[0]!
    expect(root.file).toBe('s-root.jsonl')
    expect(root.children.map((c) => c.file)).toEqual(['s-a.jsonl', 's-c.jsonl']) // 按 file 排序（确定性）
    expect(root.children[0]!.children.map((c) => c.file)).toEqual(['s-b.jsonl'])
    expect(root.children[1]!.children).toEqual([])
    expect(flatten(forest).sort()).toEqual(['s-a.jsonl', 's-b.jsonl', 's-c.jsonl', 's-root.jsonl'])
  })

  it('★ 孤儿当 root：forkedFrom 指向的源不在集合里 ⇒ 它自己成为根（不静默丢）', () => {
    const forest = sessionTree([
      lineage('s-here.jsonl'),
      // 源 `s-gone` 不在输入集合里（源被删 / 在另一个项目目录）
      lineage('s-orphan.jsonl', { sessionId: 's-gone', file: 's-gone.jsonl', seq: 4 }),
    ])
    expect(forest.map((n) => n.file).sort()).toEqual(['s-here.jsonl', 's-orphan.jsonl'])
    expect(forest.every((n) => n.children.length === 0)).toBe(true)
  })

  it('★ 环（坏日志 A↔B）不死循环：节点一个不少、恰一个带 cycle 标注', () => {
    const forest = sessionTree([
      lineage('s-a.jsonl', { sessionId: 's-b', file: 's-b.jsonl', seq: 2 }),
      lineage('s-b.jsonl', { sessionId: 's-a', file: 's-a.jsonl', seq: 2 }),
    ])
    expect(flatten(forest).sort()).toEqual(['s-a.jsonl', 's-b.jsonl']) // 没有丢
    const countCycles = (ns: readonly SessionTreeNode[]): number =>
      ns.reduce((acc, n) => acc + (n.cycle === true ? 1 : 0) + countCycles(n.children), 0)
    expect(countCycles(forest)).toBe(1) // 断环处恰好标一个
    expect(forest).toHaveLength(1) // 断环后另一条成为根的孩子
  })

  it('自环（forkedFrom.sessionId === 自己）当 root 并标 cycle', () => {
    const forest = sessionTree([lineage('s-self.jsonl', { sessionId: 's-self', file: 's-self.jsonl', seq: 1 })])
    expect(forest.map((n) => n.file)).toEqual(['s-self.jsonl'])
    expect(forest[0]!.cycle).toBe(true)
    expect(forest[0]!.children).toEqual([])
  })

  it('空输入 ⇒ 空数组；单一无 forkedFrom 会话 ⇒ 一个 root、零子', () => {
    expect(sessionTree([])).toEqual([])
    const forest = sessionTree([lineage('s-only.jsonl')])
    expect(forest).toHaveLength(1)
    expect(forest[0]!.file).toBe('s-only.jsonl')
    expect(forest[0]!.children).toEqual([])
    expect(forest[0]!.forkedFrom).toBeUndefined()
  })

  it('★ 排序不随**输入顺序**漂：兄弟与根都按 file 排（确定性重放）', () => {
    // 输入故意乱序（z 在 a 前）——若实现只按 push 顺序，这条会红
    const forest = sessionTree([
      lineage('s-root.jsonl'),
      lineage('s-z.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 2 }),
      lineage('s-a.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 3 }),
    ])
    expect(forest[0]!.children.map((c) => c.file)).toEqual(['s-a.jsonl', 's-z.jsonl'])
    expect(sessionTree([lineage('s-z.jsonl'), lineage('s-a.jsonl')]).map((n) => n.file))
      .toEqual(['s-a.jsonl', 's-z.jsonl'])
  })

  it('forkedFrom 随节点带出（供呈现显示「自 哪份@哪条」）', () => {
    const forest = sessionTree([lineage('s-root.jsonl'), lineage('s-a.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 7 })])
    expect(forest[0]!.children[0]!.forkedFrom).toEqual({ sessionId: 's-root', file: 's-root.jsonl', seq: 7 })
  })
})

describe('childrenOf：与 sessionTree 同一份派生（不漂）', () => {
  it('★ 直接子会话 = 树里该节点的 children', () => {
    const nodes: SessionLineage[] = [
      lineage('s-root.jsonl'),
      lineage('s-a.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 3 }),
      lineage('s-b.jsonl', { sessionId: 's-a', file: 's-a.jsonl', seq: 2 }),
      lineage('s-c.jsonl', { sessionId: 's-root', file: 's-root.jsonl', seq: 5 }),
    ]
    const root = sessionTree(nodes)[0]!
    expect(childrenOf(nodes, 's-root').map((n) => n.file).sort())
      .toEqual(root.children.map((n) => n.file).sort())
    expect(childrenOf(nodes, 's-a').map((n) => n.file)).toEqual(['s-b.jsonl'])
    expect(childrenOf(nodes, 's-b')).toEqual([])
    expect(childrenOf(nodes, 's-不存在')).toEqual([])
  })
})
