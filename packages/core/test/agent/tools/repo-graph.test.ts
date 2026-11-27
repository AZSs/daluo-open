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

// **`repo_graph` 对抗性测试挖出的两类**（`U-19`，2026-11-27）：
// ① 路径归一化缺失 —— 模型最常写的四种形态**全都查不到**，于是它转而逐个读文件、结构图失去价值；
// ② 非法参数静默回落 —— `max_nodes: 0` 被当成「用缺省 40」，模型不知道自己的参数没生效。
describe('[AC-38] repo_graph：路径归一化与参数校验（U-19）', () => {
  const 路径们 = [
    ['裸路径', 'packages/core/src/session/fold.ts'],
    ['`./` 前缀', './packages/core/src/session/fold.ts'],
    ['重复斜杠', 'packages//core/src/session/fold.ts'],
    ['尾斜杠', 'packages/core/src/session/fold.ts/'],
  ] as const

  for (const [名, p] of 路径们) {
    it(`★ ${名} 也要查得到（第一版报「索引里没有」，把模型赶去逐个读文件）`, async () => {
      const dir = await withIndex()
      const r = await createRepoGraphTool(dir).run({ query: 'who-imports', path: p })
      expect(r.kind, `${名} 被拒了：${out(r)}`).toBe('success')
    })
  }

  it('★ `module` 带 `./` 前缀也要**返回真内容**（不只是错误文案归一）', async () => {
    const dir = await withIndex()
    const r = await createRepoGraphTool(dir).run({ query: 'module', path: './packages/core/src/session/fold.ts' })
    expect(r.kind, `module 带 ./ 前缀被拒了：${out(r)}`).toBe('success')
    expect(out(r), '★ 要真的给出符号清单').toContain('foldSession')
  })

  it('★ 绝对路径也认（按本仓根相对化）', async () => {
    const dir = await withIndex()
    const r = await createRepoGraphTool(dir).run({ query: 'who-imports', path: join(dir, 'packages/core/src/session/fold.ts') })
    expect(r.kind, `绝对路径被拒了：${out(r)}`).toBe('success')
  })

  it('★ 真的不存在时：消息里**同时**给出原文与归一化后的形式（便于自查）', async () => {
    const dir = await withIndex()
    const r = await createRepoGraphTool(dir).run({ query: 'module', path: './nope.ts' })
    expect(r.kind).toBe('error')
    const m = out(r)
    expect(m).toContain('./nope.ts')
    expect(m, '★ 要让模型看到「我按哪个路径找的」').toContain('nope.ts')
  })

  it('★ `max_nodes` 非正整数 ⇒ **报错**（第一版静默回落成缺省 40）', async () => {
    const dir = await withIndex()
    for (const v of [0, -5]) {
      const r = await createRepoGraphTool(dir).run({ query: 'flow', symbol: 'foldSession', max_nodes: v })
      expect(r.kind, `max_nodes=${String(v)} 被静默接受了`).toBe('error')
      expect(out(r)).toContain('正整数')
    }
  })

  it('★ 缺 path 参数 ⇒ 专门说「缺参数」，不是「索引里没有 (缺 path 参数)」', async () => {
    const dir = await withIndex()
    const r = await createRepoGraphTool(dir).run({ query: 'module' })
    expect(r.kind).toBe('error')
    const m = out(r)
    expect(m).toContain('需要 path 参数')
    expect(m, '★ 不许把「缺参数」说成「索引里没有」').not.toContain('索引里没有')
  })
})

// **`U-26`**：`max_nodes` 要有上限 —— 传 100000 真会往 10 万节点走，一次调用把上下文灌满。
describe('[AC-44] repo_graph：max_nodes 上限（U-26）', () => {
  it('★ 超上限 ⇒ 报错并给替代（不是硬跑）', async () => {
    const dir = await withIndex()
    const r = await createRepoGraphTool(dir).run({ query: 'flow', symbol: 'foldSession', max_nodes: 100_000 })
    expect(r.kind).toBe('error')
    expect(out(r)).toContain('超上限')
    expect(out(r), '要给替代出口').toContain('who-imports')
  })

  it('★ 边界：正好 500 **放行**、501 报错（`>` 被改成 `>=` 时这条会红）', async () => {
    const dir = await withIndex()
    const 界 = await createRepoGraphTool(dir).run({ query: 'flow', symbol: 'foldSession', max_nodes: 500 })
    expect(界.kind, '500 是上限本身，不该被拒').not.toBe('error')
    const 超 = await createRepoGraphTool(dir).run({ query: 'flow', symbol: 'foldSession', max_nodes: 501 })
    expect(超.kind).toBe('error')
  })
})

// **`U-31` 第二轮对抗审查 P1-1**：上一版把相对路径**无条件**按会话工作目录 join ⇒
// 「仓库相对」这条本来支持的形态在子目录会话里回归了。这条同时钉住两种基准。
describe('[AC-55] repo_graph 两种路径基准都要认（U-31）', () => {
  const KEY = 'packages/core/src/session/fold.ts'

  it('★ 会话在**子目录**里时：`read_file` 形态（会话相对）能查到', async () => {
    const dir = await withIndex()
    // 会话工作目录 = 仓库里的一个子目录；模型拿 read_file 看到的相对路径是 `fold.ts`
    const 会话 = join(dir, 'packages/core/src/session')
    const r = await createRepoGraphTool(dir).run({ query: 'module', path: 'fold.ts', cwd: 会话 })
    expect(r.kind, `★ 会话相对路径查不到：${String((r as { message?: string }).message ?? '')}`).toBe('success')
  })

  it('★ **仓库相对**路径（老形态）不许回归：会话在子目录里也照样能查', async () => {
    const dir = await withIndex()
    const 会话 = join(dir, 'packages/core/src/session')
    const r = await createRepoGraphTool(dir).run({ query: 'module', path: KEY, cwd: 会话 })
    expect(r.kind, '★ 上一版就是在这里回归的（无条件 join ⇒ 拼成 <会话>/packages/... ⇒ 剥不掉根）').toBe('success')
  })

  it('★ 都查不到时：报错里是**模型真写的路径**，不是 join 出来的怪路径（只在命中时才采用 join）', async () => {
    const dir = await withIndex()
    const 会话 = join(dir, 'packages/core/src/session')
    const r = await createRepoGraphTool(dir).run({ query: 'module', path: '不存在.ts', cwd: 会话 })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      // ★ 上一版的隐患：无条件采用 join 结果 ⇒ 报错里出现 `<会话>/不存在.ts` 这种模型没写过的长路径，
      // 模型据此会去猜一个不存在的目录。
      expect(r.message, '★ 报错里出现了拼出来的路径').not.toContain('packages/core/src/session/不存在.ts')
      expect(r.message).toContain('不存在.ts')
    }
  })

  it('★ 两种基准**指向同一份**（不是碰巧都能查到不同文件）', async () => {
    const dir = await withIndex()
    const 会话 = join(dir, 'packages/core/src/session')
    const a = await createRepoGraphTool(dir).run({ query: 'module', path: 'fold.ts', cwd: 会话 })
    const b = await createRepoGraphTool(dir).run({ query: 'module', path: KEY, cwd: 会话 })
    expect(a.kind).toBe('success')
    expect(b.kind).toBe('success')
    if (a.kind === 'success' && b.kind === 'success') expect(a.output).toContain('foldSession')
  })
})
