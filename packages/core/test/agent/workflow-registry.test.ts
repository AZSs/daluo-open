import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  WORKFLOW_DEF_MAX,
  WORKFLOW_DEF_NAME_MAX,
  defineWorkflow,
  foldWorkflowDefinitions,
  readWorkflowDefinitions,
  removeWorkflow,
  workflowNameRefusal,
  type WorkflowDefEventType,
} from '../../src/agent/workflow/registry.ts'

/**
 * 项目级流程注册表（spec/workflow.md 演进「流程注册表」）。
 *
 * 判据钉三处：①**事件溯源**——投影永远由全量重放算出，写盘后重读必须等价（重启水合零机制）；
 * ②**校验前置**——非法定义**不落盘**（落盘一条脏事件 = 之后每次读都 throw，注册表整体废掉）；
 * ③**删除是墓碑**——removed 也是事件，「删过什么」可审计。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-defs-'))
  dirs.push(dir)
  return join(dir, 'workflows.jsonl')
}

const DAG = { nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } }

describe('foldWorkflowDefinitions（事件序即版本序）', () => {
  it('defined 建投影；同名后写者胜（覆盖 = 新事件，不是原地改写）', () => {
    const events: WorkflowDefEventType[] = [
      { type: 'workflow-def/defined', definition: { name: 'x', nodes: [{ id: 'old', task: 't' }], dependsOn: {} } },
      { type: 'workflow-def/defined', definition: { name: 'x', nodes: [{ id: 'new', task: 't' }], dependsOn: {} } },
    ]
    const defs = foldWorkflowDefinitions(events)
    expect(defs.size).toBe(1)
    expect(defs.get('x')?.nodes.map((n) => n.id)).toEqual(['new'])
  })

  it('removed 从投影删掉；删后再 define 复活（墓碑不是封印）', () => {
    const defs = foldWorkflowDefinitions([
      { type: 'workflow-def/defined', definition: { name: 'x', nodes: [{ id: 'a', task: 't' }], dependsOn: {} } },
      { type: 'workflow-def/removed', name: 'x' },
      { type: 'workflow-def/defined', definition: { name: 'x', nodes: [{ id: 'b', task: 't' }], dependsOn: {} } },
    ])
    expect(defs.get('x')?.nodes.map((n) => n.id)).toEqual(['b'])
  })
})

describe('defineWorkflow / readWorkflowDefinitions（落盘 → fold 闭环）', () => {
  it('define 后重读等价（水合零机制：投影 = 全量重放）', async () => {
    const file = await tempFile()
    expect((await readWorkflowDefinitions(file)).size).toBe(0) // ENOENT → 空

    const defined = await defineWorkflow(file, { name: 'ci', ...DAG })
    expect(defined).toEqual({ ok: true, replaced: false })

    const 重读 = await readWorkflowDefinitions(file)
    expect(重读.get('ci')).toEqual({ name: 'ci', ...DAG })
    // append-only：盘上是版本头 + 一条事件（覆盖不清旧事件——审计面保留旧版本）
    const 行 = (await readFile(file, 'utf8')).trimEnd().split('\n')
    expect(行.length).toBe(2)
  })

  it('同名 define = 覆盖（replaced=true），旧事件仍在盘上（可审计）', async () => {
    const file = await tempFile()
    await defineWorkflow(file, { name: 'ci', ...DAG })
    const again = await defineWorkflow(file, { name: 'ci', ...DAG, nodes: [{ id: 'only', task: 't' }], dependsOn: {} })
    expect(again).toEqual({ ok: true, replaced: true })
    expect((await readWorkflowDefinitions(file)).get('ci')?.nodes.map((n) => n.id)).toEqual(['only'])
    const 行 = (await readFile(file, 'utf8')).trimEnd().split('\n')
    expect(行.length).toBe(3) // 版本头 + 2 条 defined 事件
  })

  it('结构非法（空 nodes / 坏节点）⇒ error 且**不落盘**', async () => {
    const file = await tempFile()
    const 空 = await defineWorkflow(file, { name: 'x', nodes: [], dependsOn: {} })
    expect(空.ok).toBe(false)
    const 坏节点 = await defineWorkflow(file, { name: 'x', nodes: [{ id: '', task: 't' }], dependsOn: {} })
    expect(坏节点.ok).toBe(false)
    const 缺task = await defineWorkflow(file, { name: 'x', nodes: [{ id: 'a' }], dependsOn: {} })
    expect(缺task.ok).toBe(false)
    expect((await readWorkflowDefinitions(file)).size).toBe(0)
    await expect(readFile(file, 'utf8')).rejects.toThrow() // 文件都没建
  })

  it('语义校验与编排器同一份：重复 id / 依赖不存在 / 环都拒', async () => {
    const file = await tempFile()
    const 重复 = await defineWorkflow(file, { name: 'x', nodes: [{ id: 'a', task: 't' }, { id: 'a', task: 't2' }], dependsOn: {} })
    expect(重复.ok).toBe(false)
    const 缺依赖 = await defineWorkflow(file, { name: 'x', nodes: [{ id: 'a', task: 't' }], dependsOn: { a: ['ghost'] } })
    expect(缺依赖.ok).toBe(false)
    const 环 = await defineWorkflow(file, {
      name: 'x',
      nodes: [{ id: 'a', task: 't' }, { id: 'b', task: 't' }],
      dependsOn: { a: ['b'], b: ['a'] },
    })
    expect(环.ok).toBe(false)
    if (!环.ok) expect(环.error).toContain('环')
    expect((await readWorkflowDefinitions(file)).size).toBe(0)
  })

  it('名字校验：空 / 首尾空白 / 超长都拒（脏名字会被 run-by-name 永远找不到）', async () => {
    const file = await tempFile()
    for (const name of ['', '  x', 'x  ', 'x'.repeat(WORKFLOW_DEF_NAME_MAX + 1)]) {
      expect((await defineWorkflow(file, { name, ...DAG })).ok).toBe(false)
    }
    expect(workflowNameRefusal('ok-name')).toBeUndefined()
  })

  it('条目上限：新名字超限拒；覆盖已有名字不受限（上限不挡更新）', async () => {
    const file = await tempFile()
    // 手写满额注册表（直接写事件行，比 define×200 快得多；无版本头也能读——首行按事件解析）。
    const 行 = Array.from({ length: WORKFLOW_DEF_MAX }, (_, i) =>
      JSON.stringify({ type: 'workflow-def/defined', definition: { name: `f${i}`, nodes: [{ id: 'a', task: 't' }], dependsOn: {} } }),
    )
    await writeFile(file, `${行.join('\n')}\n`, 'utf8')
    expect((await readWorkflowDefinitions(file)).size).toBe(WORKFLOW_DEF_MAX)

    const 新 = await defineWorkflow(file, { name: 'overflow', ...DAG })
    expect(新.ok).toBe(false)
    if (!新.ok) expect(新.error).toContain('上限')
    const 覆盖 = await defineWorkflow(file, { name: 'f0', ...DAG })
    expect(覆盖).toEqual({ ok: true, replaced: true })
  })
})

describe('removeWorkflow（墓碑语义）', () => {
  it('已注册 ⇒ ok + 投影消失；未注册 ⇒ 报错（暴露记错名字，不幂等静默）', async () => {
    const file = await tempFile()
    await defineWorkflow(file, { name: 'ci', ...DAG })
    expect(await removeWorkflow(file, 'ci')).toEqual({ ok: true })
    expect((await readWorkflowDefinitions(file)).get('ci')).toBeUndefined()
    const 再删 = await removeWorkflow(file, 'ci')
    expect(再删.ok).toBe(false)
    if (!再删.ok) expect(再删.error).toContain('未注册')
  })
})

describe('读侧坏行策略（沿用 log-io 纪律）', () => {
  it('中间坏行 ⇒ throw（逻辑脏数据必须暴露）；末行 torn tail ⇒ 容忍截断', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-defs-'))
    dirs.push(dir)

    const 中间坏 = join(dir, 'mid.jsonl')
    const good = JSON.stringify({ type: 'workflow-def/defined', definition: { name: 'a', nodes: [{ id: 'a', task: 't' }], dependsOn: {} } })
    await writeFile(中间坏, `${good}\nnot-json\n${good}\n`, 'utf8')
    await expect(readWorkflowDefinitions(中间坏)).rejects.toThrow(/corrupt workflow-defs log/)

    const 末行残 = join(dir, 'tail.jsonl')
    await writeFile(末行残, `${good}\n{"type":"workflow-def/defined","defi`, 'utf8')
    expect((await readWorkflowDefinitions(末行残)).get('a')).toBeDefined()
  })
})
