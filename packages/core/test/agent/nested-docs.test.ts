import { describe, expect, it } from 'vitest'

import {
  MAX_NESTED_DOCS_PER_TURN, nestedDocParts, nestedDocsFor, renderNestedDocsBlock,
} from '../../src/agent/nested-docs.ts'
import { READ_FILE } from '../../src/agent/tools/names.ts'

/**
 * **嵌套项目规范的懒注入**（`M-02`，对齐 CC `nested_memory` / wave `nestedMemory.ts`）。
 *
 * 钉四件事：① **只读触发**（`write_file`/`edit` 不算「读过这块」）；② **由远到近**、同目录 `AGENTS.md`
 * 优先于 `CLAUDE.md`；③ 仓根不注入（已常驻）、仓外不注入；④ 没有就一个字都不加（零回归）。
 */
const 根 = '/repo'

/** 一条成功的 read_file 调用。 */
const 读 = (path: string, ok = true) => ({
  toolName: READ_FILE,
  input: { path },
  ...(ok ? { output: '内容' } : { output: { error: '被拒' } }),
})

/** 只认这几条路径的 read（不碰盘）。 */
const reader = (files: Record<string, string>) => (p: string) => (p in files ? files[p]! : null)

describe('nestedDocsFor：从调用历史推导该注入哪些子目录规范', () => {
  it('★ 读过 packages/x/a.ts ⇒ 注入 packages/x 的 AGENTS.md（同目录 CLAUDE.md 也读，但排在后面）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/a.ts')],
      read: reader({ '/repo/packages/x/AGENTS.md': '子包规矩 A', '/repo/packages/x/CLAUDE.md': '子包规矩 B' }),
    })
    expect(docs.map((d) => d.path)).toEqual(['/repo/packages/x/AGENTS.md', '/repo/packages/x/CLAUDE.md'])
  })

  it('★ **只读触发**：write_file / edit / bash 都不算「读过这块」', () => {
    for (const toolName of ['write_file', 'edit', 'multiedit', 'bash', 'grep', 'glob']) {
      const { docs } = nestedDocsFor({
        cwd: 根, calls: [{ toolName, input: { path: '/repo/packages/x/a.ts' }, output: 'ok' }],
        read: reader({ '/repo/packages/x/AGENTS.md': 'x' }),
      })
      expect(docs, `${toolName} 不该触发`).toEqual([])
    }
  })

  it('★ 读失败（被拒/报错）不算读过', () => {
    expect(nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/a.ts', false)],
      read: reader({ '/repo/packages/x/AGENTS.md': 'x' }),
    }).docs).toEqual([])
  })

  it('★ 由远到近：深层规范排在浅层之后（冲突以后者为准）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/src/deep/a.ts')],
      read: reader({
        '/repo/packages/x/AGENTS.md': 'x 的规矩',
        '/repo/packages/x/src/AGENTS.md': 'src 的规矩',
        '/repo/packages/x/src/deep/AGENTS.md': 'deep 的规矩',
      }),
    })
    expect(docs.map((d) => d.path)).toEqual([
      '/repo/packages/x/AGENTS.md',
      '/repo/packages/x/src/AGENTS.md',
      '/repo/packages/x/src/deep/AGENTS.md',
    ])
  })

  it('★ 仓根不注入（根规范已常驻）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/a.ts')],
      read: reader({ '/repo/AGENTS.md': '根规范' }),
    })
    expect(docs, '根目录的 AGENTS.md 走 project-docs，不在这里重复').toEqual([])
  })

  it('★ 仓外文件不注入（跨根读是另一回事，别把别人的规范拉进来）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/etc/other/a.ts')],
      read: reader({ '/etc/other/AGENTS.md': '别人的规矩' }),
    })
    expect(docs).toEqual([])
  })

  it('★ 相对路径按 cwd 解析（模型常给相对路径）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('packages/x/a.ts')],
      read: reader({ '/repo/packages/x/AGENTS.md': 'x' }),
    })
    expect(docs.map((d) => d.path)).toEqual(['/repo/packages/x/AGENTS.md'])
  })

  it('★ 空文件当没有（注入空节只占 token）；超过每轮上限按由远到近截断', () => {
    expect(nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/a.ts')],
      read: reader({ '/repo/packages/x/AGENTS.md': '   \n' }),
    }).docs).toEqual([])
    const 多目录 = Array.from({ length: MAX_NESTED_DOCS_PER_TURN + 2 }, (_, i) => 读(`/repo/d${i}/a.ts`))
    const files: Record<string, string> = {}
    for (let i = 0; i < MAX_NESTED_DOCS_PER_TURN + 2; i += 1) files[`/repo/d${i}/AGENTS.md`] = `d${i}`
    expect(nestedDocsFor({ cwd: 根, calls: 多目录, read: reader(files) }).docs).toHaveLength(MAX_NESTED_DOCS_PER_TURN - 0)
  })

  it('★ 超长规范如实标「已截断」并说清原文多大', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/a.ts')],
      read: reader({ '/repo/packages/x/AGENTS.md': 'x'.repeat(41_000) }),
    })
    expect(docs[0]!.truncated).toBe(true)
    const 渲染 = renderNestedDocsBlock({ docs })!
    expect(渲染).toContain('已截断')
    expect(渲染).toContain('41000')
  })

  it('★ 没有就一个字都不加（零回归）', () => {
    expect(nestedDocParts({ cwd: 根, calls: [], read: reader({}) })).toEqual([])
  })

  it('★ 稳定：同样输入两次给同样的文本（否则每轮都会再注入一条、白炸前缀缓存）', () => {
    const 入 = { cwd: 根, calls: [读('/repo/b/a.ts'), 读('/repo/a/a.ts')], read: reader({ '/repo/a/AGENTS.md': 'A', '/repo/b/AGENTS.md': 'B' }) }
    const 一 = nestedDocParts(入)
    const 二 = nestedDocParts(入)
    expect(一).toEqual(二)
    expect(一[0]?.text).toContain('由远到近')
  })
})

/**
 * **第一轮独立审查补的判据**（这些此前"改坏也不红"）：
 * ① 整块必须塞得进 `buildContextBlock` 的单块上限，放不下的份要**如实说**（不是静默丢）；
 * ② 同深度按路径字典序（顺序稳定性不能靠 Map 插入序碰巧相同）；
 * ③ 切过工作目录后**相对路径一律跳过**（宁可少注入，绝不注入错的子树）；
 * ④ 超长单份的 `content` 真的被截断（不能只把 `truncated` 标上）。
 */
describe('预算与稳定性（第一轮审查补）', () => {
  it('★ 渲染结果塞得进单块上限（4000），放不下的份如实点名', async () => {
    const { buildContextBlock, MAX_CONTEXT_BLOCK_CHARS } = await import('../../src/agent/context-block.ts')
    const files: Record<string, string> = {}
    for (let i = 0; i < 4; i += 1) files[`/repo/d${i}/AGENTS.md`] = 'x'.repeat(5_000)
    const calls = Array.from({ length: 4 }, (_, i) => 读(`/repo/d${i}/a.ts`))
    const parts = nestedDocParts({ cwd: 根, calls, read: reader(files), maxDocs: 4 })
    const 块 = buildContextBlock(parts)!
    expect(块.length, '整块不许超过 buildContextBlock 的单块上限').toBeLessThanOrEqual(MAX_CONTEXT_BLOCK_CHARS + 200)
    expect(块, '放不下的要如实说，别静默丢').toContain('没放下')
    expect(块).toContain('read_file')
  })

  it('★ 同深度按路径字典序（顺定不靠 Map 插入序）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/b/a.ts'), 读('/repo/a/a.ts')],
      read: reader({ '/repo/a/AGENTS.md': 'A', '/repo/b/AGENTS.md': 'B' }),
    })
    expect(docs.map((d) => d.path)).toEqual(['/repo/a/AGENTS.md', '/repo/b/AGENTS.md'])
  })

  it('★ 切过工作目录后相对路径跳过（绝不注入错的子树）；绝对路径照旧', () => {
    const r = reader({ '/repo/packages/x/AGENTS.md': 'x', '/repo/other/AGENTS.md': 'other' })
    expect(nestedDocsFor({ cwd: 根, calls: [读('packages/x/a.ts')], read: r, 切过目录: true }).docs, '相对路径猜不准 ⇒ 跳过')
      .toEqual([])
    expect(nestedDocsFor({ cwd: 根, calls: [读('/repo/packages/x/a.ts')], read: r, 切过目录: true }).docs.map((d: { path: string }) => d.path))
      .toEqual(['/repo/packages/x/AGENTS.md'])
  })

  /**
   * **`reset` 回仓根也算「切过」**（第三轮审查 P1）：判据是「seq 出现过」，不是「当前值等于根」。
   * 否则「在子目录里用相对路径读过、随后 reset」这段历史会被误判成没切过 ⇒ 按根重解析 ⇒ 注入错的子树。
   */
  it('★ reset 回仓根后仍是「切过」：相对路径照样跳过', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('src/a.ts')], read: reader({ '/repo/src/AGENTS.md': 'src 的规矩' }),
      切过目录: true, // reset 之后「当前目录 == 根」，但 seq 说明切过
    })
    expect(docs, '绝不能因为「现在在根」就把相对路径按根重解析').toEqual([])
  })

  it('★ 超长单份的 content 真的被截断（不能只标不截）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo/packages/x/a.ts')],
      read: reader({ '/repo/packages/x/AGENTS.md': 'x'.repeat(41_000) }),
    })
    expect(docs[0]!.content.length).toBeLessThanOrEqual(40_000)
  })
})

/**
 * **端到端：第二轮请求体里到底有没有子包规范**（第一轮审查说「真机没可重跑证据」——
 * 这条把它变成仓库里能重跑的判据）。手法同 `project-docs.test.ts`：mock LLM 记录真请求体。
 */
describe('端到端：子包规范真的进了下一轮请求', () => {
  it('★ 第一轮读子目录文件 ⇒ 第二轮请求体里出现该子目录的 AGENTS.md；仓根规范不在其中', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { readFileTool } = await import('../../src/agent/tools/index.ts')

    const dir = await mkdtemp(join(tmpdir(), 'daluo-nested-'))
    try {
      await mkdir(join(dir, 'packages', 'x'), { recursive: true })
      await writeFile(join(dir, 'AGENTS.md'), '根规范-不该出现在这里\n')
      await writeFile(join(dir, 'packages', 'x', 'AGENTS.md'), '子包规矩：只用 pnpm\n')
      await writeFile(join(dir, 'packages', 'x', 'a.ts'), 'export const x = 1\n')
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const message = n === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'packages', 'x', 'a.ts') }) } }] }
          : { role: 'assistant', content: '读完了' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      const decision = new Context()
      await new AgentRunner().run({
        prompt: '看看 packages/x/a.ts', sessionId: 's1', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [readFileTool], env: { cwd: dir }, decision,
      })
      expect(请求体s.length, '该有两轮').toBeGreaterThanOrEqual(2)
      expect(请求体s[0], '第一轮还没读过 ⇒ 不该有子包规范').not.toContain('子包规矩')
      expect(请求体s[1], '第二轮必须有子包规范').toContain('子包规矩')
      expect(请求体s[1], '仓根规范不在这里重复注入').not.toContain('根规范-不该出现在这里')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/**
 * **与根规范同一个开关**（第一轮审查 P1）：`DALUO_PROJECT_DOCS=off` 关掉「规范注入」，
 * 就该连子目录一起关——只关一半等于控制面失效。
 */
describe('DALUO_PROJECT_DOCS=off 也盖住子目录注入', () => {
  it('★ 关掉时：读了子目录文件，第二轮请求体里也没有子包规范', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { readFileTool } = await import('../../src/agent/tools/index.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-nested-off-'))
    const 原 = process.env.DALUO_PROJECT_DOCS
    process.env.DALUO_PROJECT_DOCS = 'off'
    try {
      await mkdir(join(dir, 'packages', 'x'), { recursive: true })
      await writeFile(join(dir, 'packages', 'x', 'AGENTS.md'), '子包规矩：只用 pnpm\n')
      await writeFile(join(dir, 'packages', 'x', 'a.ts'), 'export const x = 1\n')
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const message = n === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'packages', 'x', 'a.ts') }) } }] }
          : { role: 'assistant', content: '读完了' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '看看 packages/x/a.ts', sessionId: 's1', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [readFileTool], env: { cwd: dir }, decision: new Context(),
      })
      expect(请求体s.length).toBeGreaterThanOrEqual(2)
      expect(请求体s[1], '开关关着就不许注入子目录规范').not.toContain('子包规矩')
    } finally {
      if (原 === undefined) delete process.env.DALUO_PROJECT_DOCS
      else process.env.DALUO_PROJECT_DOCS = 原
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/**
 * **第二轮独立审查补的判据**：上限按**目录**计（不是按文档份数）、被上限砍掉的份**要如实点名**、
 * 常量真被钉住（改小要红）、`/repo2` 这种**同前缀兄弟目录**不许被当成仓内。
 */
describe('上限与边界的精确判据（第二轮审查补）', () => {
  it('★ 上限按**目录**计：两个目录各带两份文件时，第三、第四个目录仍能进来', () => {
    const files: Record<string, string> = {}
    for (const d of ['a', 'b', 'c', 'd']) {
      files[`/repo/${d}/AGENTS.md`] = `${d}-Agents`
      files[`/repo/${d}/CLAUDE.md`] = `${d}-Claude`
    }
    const calls = ['a', 'b', 'c', 'd'].map((d) => 读(`/repo/${d}/x.ts`))
    const { docs } = nestedDocsFor({ cwd: 根, calls, read: reader(files), maxDocs: 4 })
    expect(new Set(docs.map((d) => d.path.split('/')[2])).size, '四个目录都该进来').toBe(4)
  })

  it('★ 被上限砍掉的份**如实点名**（不是静默消失）', () => {
    const files: Record<string, string> = {}
    for (const d of ['a', 'b', 'c']) files[`/repo/${d}/AGENTS.md`] = `${d}-Agents`
    const calls = ['a', 'b', 'c'].map((d) => 读(`/repo/${d}/x.ts`))
    const 结果 = nestedDocsFor({ cwd: 根, calls, read: reader(files), maxDocs: 2 })
    expect(结果.docs).toHaveLength(2)
    expect(结果.超上限未放下.map((d) => d.path)).toEqual(['/repo/c/AGENTS.md'])
    const 渲染 = renderNestedDocsBlock(结果)!
    expect(渲染, '渲染层要点名').toContain('没放下')
    expect(渲染).toContain('/repo/c/AGENTS.md')
  })

  it('★ `/repo2` 同前缀兄弟目录**不算仓内**（`startsWith(根)` 那种写法会误注入）', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [读('/repo2/pkg/a.ts')],
      read: reader({ '/repo2/pkg/AGENTS.md': '别人家的规矩' }),
    })
    expect(docs).toEqual([])
  })

  it('★ 常量被钉住：读盘上限 40000、每轮上限 4（改小要红）', async () => {
    const m = await import('../../src/agent/nested-docs.ts')
    expect(m.MAX_NESTED_DOC_CHARS).toBe(40_000)
    expect(m.MAX_NESTED_DOCS_PER_TURN).toBe(4)
  })

  it('★ `output === undefined`（结果没到）不算读过', () => {
    const { docs } = nestedDocsFor({
      cwd: 根, calls: [{ toolName: READ_FILE, input: { path: '/repo/packages/x/a.ts' } }],
      read: reader({ '/repo/packages/x/AGENTS.md': 'x' }),
    })
    expect(docs).toEqual([])
  })
})

/**
 * **开关走"装配方算好的生效值"**（第二轮审查 P1）：`RunInput.projectDocsDisabled` 为真时必须不注入，
 * 哪怕 `process.env` 里没有它——宿主（server）的配置面 env 与进程 env 可以不同，两处各读一份就会半开关。
 */
describe('开关的生效值走 ctx（不靠 process.env）', () => {
  it('★ 只给 `projectDocsDisabled: true`（env 里没有）⇒ 第二轮请求体里没有子包规范', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { readFileTool } = await import('../../src/agent/tools/index.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-nested-ctx-'))
    const 原 = process.env.DALUO_PROJECT_DOCS
    delete process.env.DALUO_PROJECT_DOCS // 关键：env 里**没有**这个开关
    try {
      await mkdir(join(dir, 'packages', 'x'), { recursive: true })
      await writeFile(join(dir, 'packages', 'x', 'AGENTS.md'), '子包规矩：只用 pnpm\n')
      await writeFile(join(dir, 'packages', 'x', 'a.ts'), 'export const x = 1\n')
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const message = n === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'packages', 'x', 'a.ts') }) } }] }
          : { role: 'assistant', content: '读完了' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '看看 packages/x/a.ts', sessionId: 's1', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [readFileTool], env: { cwd: dir }, decision: new Context(),
        projectDocsDisabled: true, // 宿主算好的生效值
      })
      expect(请求体s.length).toBeGreaterThanOrEqual(2)
      expect(请求体s[1], '生效值说关就关（不许去 process.env 再猜一次）').not.toContain('子包规矩')
    } finally {
      if (原 === undefined) delete process.env.DALUO_PROJECT_DOCS
      else process.env.DALUO_PROJECT_DOCS = 原
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/**
 * **跨轮去重**（第三轮审查：原验收判据③「再读同子树第二个文件 ⇒ 不重复注入」一直没有测试，
 * 于是「每轮都追加」这种改坏保持绿灯）。
 */
describe('跨轮去重：同子树的第二份文件不再追加一遍规范', () => {
  it('★ 两轮各读同子树一个文件 ⇒ 第三轮请求体里子包规范**只出现一次**', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { readFileTool } = await import('../../src/agent/tools/index.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-nested-dedup-'))
    try {
      await mkdir(join(dir, 'packages', 'x'), { recursive: true })
      await writeFile(join(dir, 'packages', 'x', 'AGENTS.md'), '子包规矩：只用 pnpm\n')
      await writeFile(join(dir, 'packages', 'x', 'a.ts'), 'a\n')
      await writeFile(join(dir, 'packages', 'x', 'b.ts'), 'b\n')
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const 读某个 = (f: string, id: string) => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'packages', 'x', f) }) } }] })
        const message = n === 1 ? 读某个('a.ts', 'c1') : n === 2 ? 读某个('b.ts', 'c2') : { role: 'assistant', content: '好了' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n <= 2 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '看看 packages/x', sessionId: 's1', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [readFileTool], env: { cwd: dir }, decision: new Context(),
      })
      expect(请求体s.length).toBeGreaterThanOrEqual(3)
      // 第三轮：同一份规范只该有一条（块没变 ⇒ 前缀去重跳过追加）
      const 次数 = 请求体s[2]!.split('子包规矩').length - 1
      expect(次数, '同一份子包规范不该每轮再追加一条').toBe(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/** **子运行继承开关**（第三轮审查 P1）：子代理/验证者/团队成员的嵌套 run 不许回退到 process.env 再猜一次。 */
describe('子运行继承规范注入开关（源码级，因为子运行难以在本文件里稳定构造）', () => {
  it('★ 三处子运行都继承 `projectDocsDisabled`（与 projectDocs 同样传递）', async () => {
    const { readFileSync } = await import('node:fs')
    const { dirname, join } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'agent', 'runner.ts'), 'utf8')
    const 继承处 = src.split('\n').filter((l) => l.includes('projectDocs: input.projectDocs')).length
    const 开关处 = src.split('\n').filter((l) => l.includes('projectDocsDisabled: input.projectDocsDisabled')).length
    expect(继承处, 'projectDocs 的继承点').toBe(4) // 3 处子运行 + 1 处主 stepCtx
    expect(开关处, '每一处 projectDocs 都要带上开关（少一处就半开关）').toBe(继承处)
  })
})

/**
 * **块次序**（第三轮审查 P1-3）：嵌套块必须排在记忆块**之前**——记忆块的前缀去重不变量依赖
 * 「正文消失 = 尾部缩短 = 仍是前缀」；会增长的嵌套块放在它后面，正文一消失就不再是前缀 ⇒ 白追加整块。
 * 判据直接看真请求体里两个块的先后。
 */
describe('块次序：nested-docs 在 memory 之前', () => {
  it('★ 同一条请求体里 [context:nested-docs] 出现在 [context:memory-index] 之前', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { readFileTool } = await import('../../src/agent/tools/index.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-nested-order-'))
    try {
      await mkdir(join(dir, 'packages', 'x'), { recursive: true })
      await writeFile(join(dir, 'packages', 'x', 'AGENTS.md'), '子包规矩\n')
      await writeFile(join(dir, 'packages', 'x', 'a.ts'), 'a\n')
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const message = n === 1
          ? { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: join(dir, 'packages', 'x', 'a.ts') }) } }] }
          : { role: 'assistant', content: '好了' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '看看 packages/x', sessionId: 's1', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [readFileTool], env: { cwd: dir }, decision: new Context(),
        // 让记忆索引也出现在同一轮（否则没有可比对象）
        autoRecall: {
          store: {
            recallRanked: () => [{ key: 'k1', content: '一条记忆', scope: 'projects' } as never],
            // 索引非空才会出现 `[context:memory-index]`——没有它这条判据就静默跳过（第一版就是这样，等于没测）
            indexText: () => '- k1 一条记忆',
          },
          limit: 1,
        },
      })
      // 只看**最近那条** context 消息：历史里还留着上一轮的块，拿整个请求体比会读到旧的那条
      const 体 = JSON.parse(请求体s[1]!) as { messages: { role: string; content: string; source?: string }[] }
      const 上下文s = 体.messages.filter((m) => m.role === 'user' && m.content.includes('[context:'))
      const 最近 = 上下文s.at(-1)!.content
      const 嵌套 = 最近.indexOf('[context:nested-docs]')
      const 记忆 = 最近.indexOf('[context:memory')
      expect(嵌套, '这一轮该有嵌套块').toBeGreaterThan(-1)
      expect(记忆, '这一轮该有记忆索引块（否则这条判据等于没测）').toBeGreaterThan(-1)
      expect(嵌套, '嵌套块必须排在记忆块之前（前缀去重不变量）').toBeLessThan(记忆)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/** **生产函数级**的「切过目录」接线（第四轮审查 P1-2：此前只在 `nestedDocsFor` 上测，生产入口藏了参数）。 */
describe('生产入口也带「切过目录」', () => {
  it('★ `nestedDocParts` 收这个参数：切过 ⇒ 相对路径不注入（改坏会红）', () => {
    const parts = nestedDocParts({
      cwd: 根, calls: [读('src/a.ts')], read: reader({ '/repo/src/AGENTS.md': 'src 的规矩' }), 切过目录: true,
    })
    expect(parts).toEqual([])
    // 阴性对照：没切过时同样的输入**要**注入（否则上面那条可能是「永远不注入」）
    const 没切过 = nestedDocParts({ cwd: 根, calls: [读('src/a.ts')], read: reader({ '/repo/src/AGENTS.md': 'src 的规矩' }) })
    expect(没切过).toHaveLength(1)
  })
})
