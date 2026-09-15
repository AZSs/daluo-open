import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../../src/agent/runner.ts'
import { LlmClient } from '../../../src/llm/client.ts'
import { assembleSystemPrompt, renderToolPreference } from '../../../src/agent/system-prompt.ts'
import { createRepoGraphTool } from '../../../src/agent/tools/repo-graph.ts'
import { REPO_GRAPH } from '../../../src/agent/tools/names.ts'
import type { CodeGraphIndex } from '../../../src/agent/code-graph.ts'

/**
 * `repo_graph` 工具（spec/code-graph.md）：派生索引的**只读**查询面。
 * 关键判据：① 索引缺失/损坏 → **可行动的错误**（不是空结果、不是静默成功）
 * ② 每条引用给 `文件:行号`（闸可验）③ 纯只读，无副作用。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const INDEX: CodeGraphIndex = {
  version: 2, root: '/r', parser: 'tsc', generatedAt: 'T',
  files: {
    'packages/core/src/session/fold.ts': {
      hash: 'h1', lines: 300,
      symbols: [{ name: 'foldSession', kind: 'function', line: 42 }],
      imports: [{ spec: './event/schema.ts', resolved: 'packages/core/src/session/event/schema.ts', kind: 'static', confidence: 'resolved' }],
    },
    'packages/core/src/session/event-log.ts': {
      hash: 'h2', lines: 120,
      symbols: [{ name: 'EventLog', kind: 'class', line: 20 }],
      imports: [{ spec: './fold.ts', resolved: 'packages/core/src/session/fold.ts', kind: 'static', confidence: 'resolved' }],
    },
  },
}

async function withIndex(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rg-'))
  dirs.push(dir)
  await mkdir(join(dir, '.daluo/index'), { recursive: true })
  await writeFile(join(dir, '.daluo/index/code-graph.json'), JSON.stringify(INDEX), 'utf8')
  return dir
}
async function emptyDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rg-'))
  dirs.push(dir)
  return dir
}
const out = (r: { kind: string } & Record<string, unknown>): string => (r.kind === 'success' ? String(r.output) : String(r.message))

describe('repo_graph：工具契约与错误可行动性', () => {
  it('★ 契约：readOnly=true、name 走单一来源常量', () => {
    const tool = createRepoGraphTool('/tmp')
    expect(tool.name).toBe(REPO_GRAPH)
    expect(tool.readOnly).toBe(true)
  })

  it('★ 索引缺失 → **可行动的错误**（含重建命令），不是空结果也不是成功', async () => {
    const tool = createRepoGraphTool(await emptyDir())
    const r = await tool.run({ query: 'stats' })
    expect(r.kind).toBe('error')
    // 断言要**只命中「缺失」分支**的措辞——首版只断言 `code-graph.ts`，而「损坏」分支文案里也有它，
    // 于是「缺失时假装有索引」的变异照样绿（弱断言，被变异测试抓到）
    expect(out(r)).toContain('不存在')
    expect(out(r)).toContain('先在仓库根运行')
    expect(out(r)).toContain('code-graph.ts')
  })

  it('★ 索引损坏 → 报错并提示重建（不静默当空）', async () => {
    const dir = await emptyDir()
    await mkdir(join(dir, '.daluo/index'), { recursive: true })
    await writeFile(join(dir, '.daluo/index/code-graph.json'), '{ not json', 'utf8')
    const r = await createRepoGraphTool(dir).run({ query: 'stats' })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('重建')
  })

  it('★ 索引版本过期 → 可行动的错误（提示重跑重建），不静默按旧语义消费', async () => {
    const dir = await emptyDir()
    await mkdir(join(dir, '.daluo/index'), { recursive: true })
    // 盘上放旧版本索引：写侧 bump CURRENT_INDEX_VERSION 的防线不能被读侧架空
    const stale = { ...INDEX, version: 1 as unknown as 2 }
    await writeFile(join(dir, '.daluo/index/code-graph.json'), JSON.stringify(stale), 'utf8')
    const r = await createRepoGraphTool(dir).run({ query: 'stats' })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('版本过期')
    expect(out(r)).toContain('code-graph.ts')
  })

  it('未知 query → 报错列出可用值（不猜）', async () => {
    const r = await createRepoGraphTool(await withIndex()).run({ query: 'nope' })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('stats')
  })
})

describe('repo_graph：四查询输出', () => {
  it('stats：规模 + 按包分布', async () => {
    const text = out(await createRepoGraphTool(await withIndex()).run({ query: 'stats' }))
    expect(text).toContain('2 文件')
    expect(text).toContain('2 导出符号')
    expect(text).toContain('packages/core(2)')
    // 基准行标注的是生成时间（ISO 时间戳），不是 commit——标错会误导追溯
    expect(text).toContain('生成时间=T')
    expect(text).not.toContain('commit=')
  })

  it('★ module：导出符号带 `文件:行号`（闸可验）+ 依赖', async () => {
    const text = out(await createRepoGraphTool(await withIndex()).run({ query: 'module', path: 'packages/core/src/session/fold.ts' }))
    expect(text).toContain('foldSession')
    expect(text).toContain('packages/core/src/session/fold.ts:42') // 行号必须给
    expect(text).toContain('300 行')
    expect(text).toContain('packages/core/src/session/event/schema.ts')
  })

  it('module：路径不在索引 → 可行动的错误（提示核对相对路径）', async () => {
    const r = await createRepoGraphTool(await withIndex()).run({ query: 'module', path: 'nope.ts' })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('仓库相对路径')
  })

  it('who-imports：列出依赖方与其说明符（影响面）', async () => {
    const text = out(await createRepoGraphTool(await withIndex()).run({ query: 'who-imports', path: 'packages/core/src/session/fold.ts' }))
    expect(text).toContain('packages/core/src/session/event-log.ts')
    expect(text).toContain('./fold.ts')
  })

  it('who-imports：叶节点 → 明确说「没有」，不是空串', async () => {
    const text = out(await createRepoGraphTool(await withIndex()).run({ query: 'who-imports', path: 'packages/core/src/session/event-log.ts' }))
    expect(text).toContain('没有仓内文件直接依赖')
  })

  it('★ flow：起点带行号、按深度缩进、**有界**（max_nodes 生效）', async () => {
    const tool = createRepoGraphTool(await withIndex())
    const full = out(await tool.run({ query: 'flow', symbol: 'foldSession' }))
    expect(full).toContain('packages/core/src/session/fold.ts:42') // 定义处带行号
    expect(full).toContain('packages/core/src/session/event-log.ts') // 沿边可达
    const tiny = out(await tool.run({ query: 'flow', symbol: 'foldSession', max_nodes: 1 }))
    expect(tiny).toContain('已截断')
  })

  it('flow：符号不存在 → 说明「只索引导出符号」，不抛错', async () => {
    const text = out(await createRepoGraphTool(await withIndex()).run({ query: 'flow', symbol: 'noSuch' }))
    expect(text).toContain('未找到导出符号')
  })

  it('flow：缺 symbol 参数 → 可行动的错误', async () => {
    const r = await createRepoGraphTool(await withIndex()).run({ query: 'flow' })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('symbol')
  })
})

describe('指引层（spec/code-graph.md 指引层）：知道有这工具 + 大项目先建图', () => {
  it('★ 工具在场 → 指引出现（含「大项目先建图」与工具名）；不在场 → 不出现（不误导）', () => {
    const on = assembleSystemPrompt({ hasTool: () => true, codeGraph: true })
    expect(on).toContain('大项目先建图')
    expect(on).toContain(REPO_GRAPH)
    const off = assembleSystemPrompt({ hasTool: () => false, codeGraph: false })
    expect(off).not.toContain('大项目先建图')
  })

  it('★ 工具偏好行：在场时把「搞清结构用它」写进工具选择偏好（不在场不提，免误导）', () => {
    const on = renderToolPreference((n) => n === REPO_GRAPH)
    expect(on).toContain(REPO_GRAPH)
    expect(on).toContain('搞清结构')
    expect(renderToolPreference(() => false)).not.toContain(REPO_GRAPH)
  })

  it('★ 装配级：注册了 repo_graph 的 run，首个请求体的 system 里就带这条指引（接线真生效）', async () => {
    const dir = await withIndex()
    const bodies: string[] = []
    let i = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body ?? ''))
      i += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好了' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const decision = new Context()
    const logFile = join(dir, 's.jsonl')
    await new AgentRunner().run({
      prompt: '看看结构', sessionId: 's1', logFile, decision,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      tools: [createRepoGraphTool(dir)],
      budget: { maxTurns: 3 },
    })
    expect(bodies[0]).toContain('大项目先建图') // 指引在首个请求里
    expect(bodies[0]).toContain(REPO_GRAPH)
    await decision.fiber.dispose()
  }, 30_000)
})
