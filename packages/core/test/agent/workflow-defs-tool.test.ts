import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createWorkflowTool } from '../../src/agent/tools/workflow.ts'
import { readWorkflowDefinitions } from '../../src/agent/workflow/registry.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'
import type { Tool } from '../../src/agent/tool.ts'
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

  it('list 按名字码点序（不是 define/事件序；与 SDK registry.list 同口径）', async () => {
    const { tool } = await 装配()
    await tool.run({ action: 'define', name: 'z', ...DAG })
    await tool.run({ action: 'define', name: 'a', nodes: [{ id: 'x', task: 't' }] })
    const out = await tool.run({ action: 'list' })
    const 文本 = out.kind === 'success' ? String(out.output) : ''
    expect(文本.indexOf('- a（')).toBeLessThan(文本.indexOf('- z（'))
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

/**
 * ② 注册表读取失败是**结果**不是崩溃（`tool.ts:3`）。
 *
 * 此前四个动作（list / define / remove / run-by-name）全是裸 `await readWorkflowDefinitions`，
 * 而 `loadEventLines` 对中间坏行、未知事件类型、高版本头一律 throw；`run()` 没有 try/catch，
 * 上层 `tool-dispatch` → `Scheduler.run` 也没有兜底 ⇒ 一次坏注册表把整个会话 run 崩掉。
 */
describe('注册表读取失败（②：工具错误是结果不是崩溃）', () => {
  async function 装配坏注册表(content: string) {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-bad-defs-'))
    dirs.push(dir)
    const file = join(dir, 'workflows.jsonl')
    await writeFile(file, content, 'utf8')
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
      definitionsFile: file,
    })
    return tool
  }

  it('中间坏行：四个注册表动作都返回 error（不 throw），点名 corrupt 与动作', async () => {
    const tool = await 装配坏注册表('{"$daluoFormat":1}\n{"type":"not-a-workflow-def"}\n')
    for (const input of [{ action: 'list' }, { action: 'define', name: 'ci', ...DAG }, { action: 'remove', name: 'ci' }, { name: 'ci' }]) {
      const out = await tool.run(input)
      expect(out.kind, `${JSON.stringify(input)} 必须返回 error`).toBe('error')
      const message = out.kind === 'error' ? out.message : ''
      expect(message).toContain('corrupt')
      expect(message).toContain('工具错误（已结果化）')
    }
  })

  it('高版本头：返回 error 并点名版本（不崩），内联 DAG 不受影响', async () => {
    const tool = await 装配坏注册表('{"$daluoFormat":99}\n')
    const listed = await tool.run({ action: 'list' })
    expect(listed.kind).toBe('error')
    expect(listed.kind === 'error' ? listed.message : '').toContain('format version 99')
    // 内联路径不读注册表：坏注册表不该连累它
    const inline = await tool.run({ ...DAG })
    expect(inline.kind).toBe('success')
  })
})

/**
 * ⑤/① 的对抗补漏（2026-11-29 批次一审查）：
 * `define` 是「声明」入口，不能把一条**永远跑不动**的流程存成成功，也不能让 zod 的 record 把
 * `__proto__` 依赖键静默丢掉（内联路径会 fail loud、注册路径却「成功」）。
 */
describe('注册表定义复用 tools / dependsOn 契约', () => {
  it('define `tools: []` ⇒ 成功且存 []（零工具合法，S3/D4）', async () => {
    const { tool, file } = await 装配()
    const out = await tool.run({ action: 'define', name: 'empty-tools', nodes: [{ id: 'a', task: 't', tools: [] }] })
    expect(out.kind).toBe('success')
    expect((await readWorkflowDefinitions(file)).get('empty-tools')?.nodes[0]?.tools).toEqual([])
  })

  it('define 的 model/writes/retries 落盘可读回；按名跑透传 roleModel（S3/D4）', async () => {
    const { tool, file } = await 装配()
    const out = await tool.run({
      action: 'define',
      name: 'full',
      nodes: [{ id: 'a', task: 't', model: 'm1', writes: ['src/**'], retries: 1 }],
    })
    expect(out.kind).toBe('success')
    const def = (await readWorkflowDefinitions(file)).get('full')
    expect(def?.nodes[0]).toMatchObject({ model: 'm1', writes: ['src/**'], retries: 1 })

    const 收到: (string | undefined)[] = []
    const 新会话 = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId, roleModel }: { prompt: string; logFile: string; sessionId?: string; roleModel?: string }) => {
        收到.push(roleModel)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
      definitionsFile: file,
    })
    expect((await 新会话.run({ name: 'full' })).kind).toBe('success')
    expect(收到).toEqual(['m1'])
  })

  it('define 的写集相交 ⇒ 落盘 dependsOn 带自动边（S7：注册表存最终图）', async () => {
    const { tool, file } = await 装配()
    const out = await tool.run({
      action: 'define',
      name: 'writes-edge',
      nodes: [
        { id: 'a', task: 't', writes: ['src/x.ts'] },
        { id: 'b', task: 't', writes: ['src/x.ts'] },
      ],
    })
    expect(out.kind).toBe('success')
    expect((await readWorkflowDefinitions(file)).get('writes-edge')?.dependsOn).toMatchObject({ b: ['a'] })
  })

  it('define tools: [] 后按名跑 ⇒ 子 run 真的拿到 0 个工具（S3）', async () => {
    const { tool, file } = await 装配()
    await tool.run({ action: 'define', name: 'zero', nodes: [{ id: 'a', task: 't', tools: [] }] })
    const received: (readonly Tool[] | undefined)[] = []
    const 新会话 = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [{
        name: 'read_file', description: 'stub', parameters: { type: 'object', properties: {} }, readOnly: true,
        run: async () => ({ kind: 'success', output: 'x' }),
      }],
      runSubagent: async ({ logFile, sessionId, tools }: { prompt: string; logFile: string; sessionId?: string; tools?: readonly Tool[] }) => {
        received.push(tools)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
      definitionsFile: file,
    })
    expect((await 新会话.run({ name: 'zero' })).kind).toBe('success')
    expect(received[0]).toEqual([])
  })

  it('define 的工具名会被 trim（内联能跑 ⇔ 注册后能跑）', async () => {
    const { tool, file } = await 装配()
    const out = await tool.run({ action: 'define', name: 'trimmed', nodes: [{ id: 'a', task: 't', tools: [' read_file '] }] })
    expect(out.kind).toBe('success')
    expect((await readWorkflowDefinitions(file)).get('trimmed')?.nodes[0]?.tools).toEqual(['read_file'])
  })

  it('register 后按名跑：trim 过的 tools 真的传进子代理', async () => {
    const { tool, file } = await 装配()
    await tool.run({ action: 'define', name: 'trimmed', nodes: [{ id: 'a', task: 't', tools: [' read_file '] }] })
    const received: string[][] = []
    const 子工具: Tool = {
      name: 'read_file', description: 'stub', parameters: { type: 'object', properties: {} }, readOnly: true,
      run: async () => ({ kind: 'success', output: 'x' }),
    }
    const 新会话 = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [子工具],
      runSubagent: async ({ logFile, sessionId, tools }: { prompt: string; logFile: string; sessionId?: string; tools?: readonly Tool[] }) => {
        received.push((tools ?? []).map((t) => t.name))
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
      definitionsFile: file,
    })
    const out = await 新会话.run({ name: 'trimmed' })
    expect(out.kind).toBe('success')
    expect(received).toEqual([['read_file']])
  })

  it('define 的 dependsOn 含 __proto__ 键 ⇒ error（zod record 会静默丢它）', async () => {
    const { tool, file } = await 装配()
    const dependsOn = JSON.parse('{"__proto__":["a"]}') as Record<string, string[]>
    const out = await tool.run({ action: 'define', name: 'proto', nodes: [{ id: 'a', task: 't' }], dependsOn })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('__proto__')
    expect((await readWorkflowDefinitions(file)).size).toBe(0)
  })

  it('手写注册表含 __proto__ 依赖键 ⇒ 读侧 fail loud（不静默丢边）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-proto-read-'))
    dirs.push(dir)
    const file = join(dir, 'workflows.jsonl')
    await writeFile(
      file,
      '{"$daluoFormat":1}\n'
        + '{"type":"workflow-def/defined","definition":{"name":"proto","nodes":[{"id":"a","task":"t"}],"dependsOn":{"__proto__":["a"]}}}\n',
      'utf8',
    )
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }),
      definitionsFile: file,
    })
    const out = await tool.run({ action: 'list' })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('__proto__')
  })
})
