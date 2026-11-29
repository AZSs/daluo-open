import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createWorkflowTool } from '../../src/agent/tools/workflow.ts'
import { readWorkflowDefinitions } from '../../src/agent/workflow/registry.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'
import { 写子会话日志 } from './workflow-log-fixture.ts'

/**
 * 流程注册表的**工具面**（spec/workflow.md 演进「流程注册表」）。
 *
 * 判据：注册与执行是**同一个工具**（action 分派，工具数不膨胀），且**跨会话闭环**成立——
 * define 落盘 → 新进程（这里用新的 readWorkflowDefinitions 读，等价于重启）→ run + name 真跑那份 DAG。
 * 「一次注册、以后只报名字」是这一片存在的全部理由；缺了 run-by-name 那一跳，注册表就只是个记事本。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

const DAG = { nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } }

async function 装配(opts: { definitionsFile?: boolean } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-tool-'))
  dirs.push(dir)
  const file = join(dir, 'workflows.jsonl')
  const events: EventBody[] = []
  const annotate = async (event: EventBody): Promise<void> => {
    events.push(event)
  }
  const runSubagent = async ({ sessionId, logFile }: { prompt: string; logFile: string; sessionId?: string }) => {
    await 写子会话日志(logFile, sessionId ?? 'child')
    return {
      reply: `R(${sessionId ?? '?'})`,
      logFile,
      sessionId: sessionId ?? 'x',
    }
  }
  const tool = createWorkflowTool({
    annotate,
    runSubagent,
    subagentTools: [],
    ...(opts.definitionsFile === false ? {} : { definitionsFile: file }),
  })
  return { tool, file, events }
}

describe('workflow 工具的注册表动作', () => {
  it('list 空注册表 ⇒ 引导先 define（不是空字符串）', async () => {
    const { tool } = await 装配()
    const out = await tool.run({ action: 'list' })
    expect(out.kind).toBe('success')
    expect(out.kind === 'success' ? out.output : '').toContain('注册表为空')
  })

  it('★ define 落盘 → 重读（=重启水合）→ list 回显 → run+name 真跑那份 DAG', async () => {
    const { tool, file } = await 装配()

    const defined = await tool.run({ action: 'define', name: 'ci', ...DAG })
    expect(defined.kind).toBe('success')
    expect(defined.kind === 'success' ? defined.output : '').toContain("已注册流程 'ci'")
    // 落盘是真相：另一份读入口（新进程等价）能看到
    expect((await readWorkflowDefinitions(file)).get('ci')).toEqual({ name: 'ci', ...DAG })

    const listed = await tool.run({ action: 'list' })
    const 列表 = listed.kind === 'success' ? listed.output : ''
    expect(列表).toContain('ci（2 个 node')
    expect(列表).toContain('a→b')
  })

  it('★ run + name 跑的是**注册那份** DAG（不是内存里的、不是内联的）', async () => {
    const { tool, file, events } = await 装配()
    await tool.run({ action: 'define', name: 'ci', ...DAG })
    // 另一会话：只有名字，没有 nodes
    const 新会话 = createWorkflowTool({
      annotate: async (event) => {
        events.push(event)
      },
      runSubagent: async ({ prompt, logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: `ok:${prompt}`, logFile, sessionId: sessionId ?? 'x' }
      },
      subagentTools: [],
      definitionsFile: file,
    })
    const out = await 新会话.run({ name: 'ci' })
    expect(out.kind).toBe('success')
    const start = events.find((e) => e.type === 'workflow/start')
    expect(start?.type === 'workflow/start' ? start.nodes.map((n) => n.id) : []).toEqual(['a', 'b'])
    expect(start?.type === 'workflow/start' ? start.dependsOn : undefined).toEqual({ b: ['a'] })
  })

  it('define 同名 ⇒ 如实回告「已更新」（覆盖是显式语义，不是静默）', async () => {
    const { tool } = await 装配()
    await tool.run({ action: 'define', name: 'ci', ...DAG })
    const again = await tool.run({ action: 'define', name: 'ci', nodes: [{ id: 'only', task: 't' }] })
    expect(again.kind).toBe('success')
    expect(again.kind === 'success' ? again.output : '').toContain('已更新流程')
  })

  it('define 缺 name / 名字非法 ⇒ error（脏名字会让 run-by-name 永远找不到）', async () => {
    const { tool, file } = await 装配()
    const 缺名 = await tool.run({ action: 'define', ...DAG })
    expect(缺名.kind).toBe('error')
    const 空白名 = await tool.run({ action: 'define', name: '  ci', ...DAG })
    expect(空白名.kind).toBe('error')
    expect((await readWorkflowDefinitions(file)).size).toBe(0)
  })

  it('run + name 未注册 ⇒ error 指路 list/define；name 与 nodes 互斥', async () => {
    const { tool } = await 装配()
    const 未注册 = await tool.run({ name: 'ghost' })
    expect(未注册.kind).toBe('error')
    expect(未注册.kind === 'error' ? 未注册.message : '').toContain('未注册')
    const 互斥 = await tool.run({ name: 'ci', nodes: [{ id: 'a', task: 't' }] })
    expect(互斥.kind).toBe('error')
    expect(互斥.kind === 'error' ? 互斥.message : '').toContain('互斥')
  })

  it('remove ⇒ 已移除 + 之后跑不到；重复移除 ⇒ error（暴露记错名字）', async () => {
    const { tool } = await 装配()
    await tool.run({ action: 'define', name: 'ci', ...DAG })
    const removed = await tool.run({ action: 'remove', name: 'ci' })
    expect(removed.kind).toBe('success')
    expect(removed.kind === 'success' ? removed.output : '').toContain("已移除流程 'ci'")
    expect((await tool.run({ name: 'ci' })).kind).toBe('error')
    expect((await tool.run({ action: 'remove', name: 'ci' })).kind).toBe('error')
  })

  it('未装配 definitionsFile ⇒ 四个注册表动作都明确报「未装配」（不静默假装有）；内联 nodes 不受影响', async () => {
    const { tool } = await 装配({ definitionsFile: false })
    for (const input of [{ action: 'list' }, { action: 'define', name: 'ci', ...DAG }, { action: 'remove', name: 'ci' }, { name: 'ci' }]) {
      const out = await tool.run(input)
      expect(out.kind).toBe('error')
      expect(out.kind === 'error' ? out.message : '').toContain('未装配')
    }
    // 内联 DAG 与注册表无关：缺装配也照跑
    expect((await tool.run({ ...DAG })).kind).toBe('success')
  })
})
