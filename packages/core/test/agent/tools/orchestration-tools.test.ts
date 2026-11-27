import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'

import { createWorktreeTool, worktreeDirOf } from '../../../src/agent/tools/worktree.ts'
import { createNotifyTool } from '../../../src/agent/tools/notify.ts'
import { createMonitorTool, MONITOR_MAX_MS } from '../../../src/agent/tools/monitor.ts'
import { taskStopTool } from '../../../src/agent/tools/task.ts'
import { createSessionReadTool } from '../../../src/agent/tools/session-read.ts'
import { bashTool } from '../../../src/agent/tools/bash.ts'
import { openFileTool } from '../../../src/agent/tools/open-file.ts'
import { writeFileTool } from '../../../src/agent/tools/write-file.ts'
import { subagentStopTool } from '../../../src/agent/tools/agent-query.ts'

/**
 * **编排类工具面**（`P2`，spec/tools.md「工具清单」）：worktree（并行隔离）/ notify（提醒人）/
 * monitor（等产物变化）。判据：三个工具都**真做事**或**如实失败**——没有"静默成功"的通道。
 */

const exec = promisify(execFile)
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})
async function gitRepo(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'daluo-wt-'))
  清理.push(dir)
  await exec('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  await exec('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir })
  return dir
}

describe('worktree 工具（list/add/remove；只在本仓 .daluo/worktrees 下）', () => {
  it('★ add 建出真工作树 → list 看得到 → remove 删得掉', async () => {
    const cwd = await gitRepo()
    const tool = createWorktreeTool({ cwd })
    const add = await tool.run({ action: 'add', branch: 'wt-one' })
    expect(add.kind, add.kind === 'error' ? add.message : '').toBe('success')
    const 路径 = worktreeDirOf(cwd, 'wt-one')
    expect(existsSync(路径), '工作树真建出来了').toBe(true)
    const list = await tool.run({ action: 'list' })
    expect(list.kind === 'success' ? String(list.output) : '').toContain(路径)
    const rm = await tool.run({ action: 'remove', branch: 'wt-one' })
    expect(rm.kind, rm.kind === 'error' ? rm.message : '').toBe('success')
    expect(existsSync(路径), '工作树目录已删').toBe(false)
  })

  it('★ 拒绝越界路径/非法分支；脏工作树 remove 失败并如实报（不加 --force）', async () => {
    const cwd = await gitRepo()
    const tool = createWorktreeTool({ cwd })
    expect((await tool.run({ action: 'add', branch: '../escape' })).kind).toBe('error')
    expect((await tool.run({ action: 'add', branch: 'ok-branch' })).kind).toBe('success')
    const 脏 = worktreeDirOf(cwd, 'ok-branch')
    writeFileSync(join(脏, '未提交.txt'), 'x')
    const rm = await tool.run({ action: 'remove', branch: 'ok-branch' })
    expect(rm.kind, '脏工作树不该被静默删掉').toBe('error')
    if (rm.kind === 'error') expect(rm.message).toContain('git')
  })
})

describe('notify 工具（真发或如实失败，不假装成功）', () => {
  it('★ 注入通道成功 ⇒ 回执点明通道；不支持 ⇒ error 并让人别假定已提醒', async () => {
    const ok = createNotifyTool({ send: async () => ({ channel: 'desktop', detail: '测试通道' }) })
    const r = await ok.run({ title: '跑完了', body: '3 条用例全过' })
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect(String(r.output)).toContain('测试通道')
    const 无通道 = createNotifyTool({ send: async () => ({ channel: 'unsupported', detail: '没有通道' }) })
    const e = await 无通道.run({ title: 't', body: 'b' })
    expect(e.kind).toBe('error')
    if (e.kind === 'error') expect(e.message).toContain('没有通道')
    expect((await ok.run({ title: 't', body: '' })).kind).toBe('error')
  })
})

describe('monitor 工具（等 mtime/size 变化；超时如实说没变）', () => {
  it('★ 文件被改 ⇒ 返回「变了」；超时 ⇒ 返回「没有变化」；路径不存在 ⇒ 立即报错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-mon-'))
    清理.push(dir)
    const 文件 = join(dir, 'build.log')
    writeFileSync(文件, 'line1')
    const tool = createMonitorTool({ cwd: dir })
    const 等 = tool.run({ path: 'build.log', timeoutMs: 5_000 })
    setTimeout(() => writeFileSync(文件, 'line1\nline2'), 150)
    const r = await 等
    expect(r.kind).toBe('success')
    if (r.kind === 'success') expect(String(r.output)).toContain('变了')
    const 超时 = await tool.run({ path: 'build.log', timeoutMs: 80 })
    expect(超时.kind).toBe('success')
    if (超时.kind === 'success') expect(String(超时.output)).toContain('没有变化')
    const 缺 = await tool.run({ path: 'nope.log', timeoutMs: 50 })
    expect(缺.kind).toBe('error')
  })
})

// **薄覆盖四件套的对抗测试产出**（`U-18`，2026-11-27）。
// monitor / notify / task_stop / worktree 各只有 1–2 次真调用（全仓最薄），而它们的错都属于
// 「工具不报错、模型却按错的假设往下走」那一类。
describe('[AC-34] monitor：超上限不许静默截断（U-18）', () => {
  it('★ timeoutMs 超上限 ⇒ **报错**，并说清「没有偷着按上限等」', async () => {
    const t = createMonitorTool({ cwd: tmpdir() })
    const r = await t.run({ path: join(tmpdir(), '随便'), timeoutMs: MONITOR_MAX_MS + 999_999 })
    expect(r.kind, '★ 第一版静默等了 10 分钟，还劝「加大 timeoutMs」——而它已在顶点').toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('超上限')
      expect(r.message, '★ 要解释为什么不偷着等').toContain('偷着等')
    }
  })

  it('★ 负数 ⇒ 报错（不许 `Math.max(0,…)` 静默归零）', async () => {
    const t = createMonitorTool({ cwd: tmpdir() })
    const r = await t.run({ path: join(tmpdir(), '随便'), timeoutMs: -5 })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('不能为负')
  })
})

describe('[AC-35] notify：截断要如实说（U-18）', () => {
  it('★ 超长标题/正文 ⇒ 回执里点明**被截断**（第一版只说「已发」）', async () => {
    const t = createNotifyTool({ send: async () => ({ channel: 'desktop' as const, detail: '测试通道' }) })
    const r = await t.run({ title: 'T'.repeat(200), body: 'X'.repeat(1000) })
    expect(r.kind).toBe('success')
    if (r.kind !== 'success') return
    expect(r.output, '★ 不说破的话，模型以为收件人看到了全文').toContain('被截断')
    expect(r.output).toContain('200→80')
    expect(r.output).toContain('1000→400')
  })

  // 标题里不能出现裸的引号（会提前闭合字符串字面量）
  it('★ 只有空白的 body ⇒ 报错（第一版只判「等于空串」，空白照发）', async () => {
    const t = createNotifyTool({ send: async () => ({ channel: 'desktop' as const, detail: 'x' }) })
    const r = await t.run({ title: 'T', body: '   ' })
    expect(r.kind, '★ 「别发空气球」这条判据，空白与空在语义上是一回事').toBe('error')
  })
})

describe('[AC-36] worktree：失败要点出 git 的原因（U-18）', () => {
  it('★ 脏工作树 remove ⇒ 说「有未提交改动、有意不加 --force」（不许端 argv）', async () => {
    const dir = await gitRepo()
    const t = createWorktreeTool({ cwd: dir })
    expect((await t.run({ action: 'add', branch: 'dirty1' })).kind).toBe('success')
    writeFileSync(join(dir, '.daluo', 'worktrees', 'dirty1', 'x.txt'), 'untracked')
    const r = await t.run({ action: 'remove', branch: 'dirty1' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message, '★ 不许出现 `Command failed: git …`').not.toContain('Command failed')
      expect(r.message).toContain('未提交的改动')
      expect(r.message).toContain('--force')
    }
  })

  it('★ 其它 git 失败也要点出 **git 那句话**（不许端我们跑的 argv）', async () => {
    const dir = await gitRepo()
    // 先手动建出分支 ⇒ 再 add 同名分支时 git 会拒（「a branch named … already exists」），与脏树无关
    await exec('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'branch', 'already'], { cwd: dir })
    const t = createWorktreeTool({ cwd: dir })
    const r = await t.run({ action: 'add', branch: 'already' })
    expect(r.kind).toBe('error')
    if (r.kind !== 'error') return
    expect(r.message, '★ 不许出现 `Command failed: git …`').not.toContain('Command failed')
    expect(r.message, '★ 要点出 git 说的话').toMatch(/already exists|已存在/u)
  })

  it('★ add 回显的路径与 list 的**逐字一致**（同一棵树不许两个路径形态）', async () => {
    const dir = await gitRepo()
    const t = createWorktreeTool({ cwd: dir })
    const add = await t.run({ action: 'add', branch: 'same1' })
    expect(add.kind).toBe('success')
    if (add.kind !== 'success') return
    const 回显 = /已建工作树：(\S+?)(?:（|$)/u.exec(String(add.output))?.[1] ?? ''
    expect(回显, '回显应当是真身路径').not.toBe('')
    const list = await t.run({ action: 'list' })
    if (list.kind !== 'success') return
    // **按整行比**（`toContain` 在 `/private/tmp` vs `/tmp` 上会假通过：`/tmp/...` 是前者的子串）
    const 行们 = String(list.output).split('\n').map((l) => l.split(' [')[0])
    expect(行们, `★ list 里的行 ${JSON.stringify(行们)} 里没有一条等于 add 回显的 ${回显}`).toContain(回显)
  })
})

describe('[AC-37] task_stop：ID 形态宽容、失败要出声（U-18）', () => {
  it('★ 空 task_id ⇒ 报错（第一版回「任务  不存在」且 kind=success）', async () => {
    const r = await taskStopTool.run({ task_id: '' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('不能为空')
  })

  it('★ 不存在的 ID ⇒ 报错并指路（第一版是轻描淡写的 success）', async () => {
    const r = await taskStopTool.run({ task_id: 'task-999999' })
    expect(r.kind, '★ success + 「不存在」会被读成「停过了 / 它早不在了」').toBe('error')
    if (r.kind === 'error') {
      expect(r.message).toContain('没有 ID')
      expect(r.message, '★ 要指路怎么查').toContain('task_list')
    }
  })
})

// **批测（Claude Code 敌对视角）挖出的 4 条**（`U-22`，2026-11-27）。
// 共同点：**返回 success 但事实不对**，或**错误消息让人误判**。
describe('[AC-40] 批测：session_read / task_stop / glob 兜底 / 会话收窄（U-22）', () => {
  it('★ `session_read` 省 `to_seq` ⇒ 走「一步分页」，不是只读一条（#1 之后要有续读点或读完）', async () => {
    const fs = await import('node:fs/promises')
    const dir = await fs.mkdtemp(join(tmpdir(), 'daluo-sr-'))
    清理.push(dir)
    // 造一份 5 条事件的日志（seq 1..5）
    // `ts` 必须是合法 ISO（日志按 `SessionEvent` schema 校验；随便写 'T' 会整份读不出来）
    const 行 = Array.from({ length: 5 }, (_, i) => JSON.stringify({ sessionId: 's', seq: i + 1, ts: new Date().toISOString(), type: 'session/created' }))
    await fs.writeFile(join(dir, 's-1.jsonl'), `${行.join('\n')}\n`, 'utf8')
    const tool = createSessionReadTool(dir)
    const r = await tool.run({ session: 's-1.jsonl', from_seq: 1 })
    expect(r.kind).toBe('success')
    const 文本 = String(r.kind === 'success' ? r.output : '')
    const 条数 = 文本.split('\n').filter((l) => /^#\d+/u.test(l)).length
    expect(条数, '★ 第一版只回 #1（参数说明写的是「缺省 = from_seq + 一步分页」）').toBe(5)
  })

  it('★ `task_stop` 不许停**别的会话**的任务（与 task_list 同一收窄口径）', async () => {
    const { backgroundRegistry } = await import('../../../src/agent/background.ts')
    // **必须带上会话身份**，否则任务是「无主」的（无主不拦是有意设计）
    const bg = await bashTool.run({ command: 'sleep 5', cwd: tmpdir(), run_in_background: true, provenance: { sessionId: '原主', seq: 1 } } as never)
    const src = String(bg.kind === 'success' ? bg.output : '')
    const id = /task-\d+/u.exec(src)?.[0] ?? ''
    expect(id).not.toBe('')
    // 换一个会话身份来停
    const r = await taskStopTool.run({ task_id: id, provenance: { sessionId: '别人', seq: 1 } } as never)
    expect(r.kind, '★ taskId 是顺序号，猜得到 ⇒ 必须按会话收窄').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('别的会话')
    backgroundRegistry().stop(id)
  })
})

// **剩余 P2 补修**（`U-26`，2026-11-27）：把「已知未修」里**便宜且确实是缺陷**的几条修掉。
describe('[AC-42] 剩余 P2：非法输入不许抛/静默/泄漏内部名（U-26）', () => {
  it('★ `open_file` 的 path 不是字符串 ⇒ 报错，**不许抛 TypeError**', async () => {
    const r = await openFileTool.run({ path: 123, cwd: tmpdir(), 界面请求通道: { 打开文件: () => true, 交付文件: () => true } } as never)
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('非空字符串')
  })

  it('★ `open_file` 的 path 是**纯空白** ⇒ 也报错（放过空白时这条会红）', async () => {
    const r = await openFileTool.run({ path: '   ', cwd: tmpdir(), 界面请求通道: { 打开文件: () => true, 交付文件: () => true } } as never)
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('非空字符串')
  })

  it('★ `worktree` 的 add 与 remove **回显同一个路径形态**', async () => {
    const dir = await gitRepo()
    const t = createWorktreeTool({ cwd: dir })
    const add = await t.run({ action: 'add', branch: 'same2' })
    const rm = await t.run({ action: 'remove', branch: 'same2' })
    // 用「：…（」卡边界（`\S+` 会把全角括号也吞进去 —— 第一版判据就这么假红过）
    const pick = (r: typeof add): string | undefined => (r.kind === 'success' ? /：([^（]+)（/u.exec(String(r.output))?.[1] : undefined)
    expect(pick(add), 'add 的回显').toBeDefined()
    expect(pick(rm), '★ remove 必须在**删除之前**取 realpath').toBe(pick(add))
  })

  it('★ `write_file` 写目录 ⇒ 说人话，**不许泄漏内部 tmp 路径**', async () => {
    const dir = await mkdtempSync(join(tmpdir(), 'daluo-u26-'))
    清理.push(dir)
    mkdirSync(join(dir, 'adir'), { recursive: true })
    const r = await writeFileTool.run({ path: join(dir, 'adir'), content: 'x' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') {
      expect(r.message, '★ `.tmp` 是用户从没见过的内部名').not.toContain('.tmp')
      expect(r.message).toContain('目录')
    }
  })
})

// **`U-27`**：审查者点名的「自然流程没人测」—— `add` 回显的路径直接喂给 `remove(path)` 必须能删。
// 实测修前会被自己拒掉：`add` 回显 realpath（`/private/var/…`），而边界按 `resolve()` 的 `/var/…` 比。
describe('[AC-47] worktree：回显路径能直接喂回 remove（U-27）', () => {
  const pick = (r: { kind: string; output?: unknown }): string => (r.kind === 'success' ? /：([^（]+)（/u.exec(String(r.output))?.[1] ?? '' : '')

  it('★ add → 取回显 → remove(path=回显) ⇒ 成功', async () => {
    const dir = await gitRepo()
    const t = createWorktreeTool({ cwd: dir })
    const add = await t.run({ action: 'add', branch: 'rt1' })
    const 回显 = pick(add as { kind: string; output?: unknown })
    expect(回显).not.toBe('')
    const rm = await t.run({ action: 'remove', path: 回显 })
    expect(rm.kind, `★ 工具拒绝了自己的回显：${String((rm as { message?: string }).message ?? '')}`).toBe('success')
  })

  it('★ 界外路径仍要被拒（别把「认真身」修成「什么都放行」）', async () => {
    const dir = await gitRepo()
    const t = createWorktreeTool({ cwd: dir })
    const r = await t.run({ action: 'remove', path: '/etc' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('只删本仓')
  })
})

// **`U-31` 跨工具契约收尾**：`task_list` 把异步子代理显示成 `subagent:<id>`（`subagent.ts` 也这么教模型），
// 而 `subagent_stop` 原来只认裸 id、且「没停到」也回 success —— 与 `task_stop` 的 U-18 修法不一致。
describe('[AC-53] subagent_stop 认 `subagent:` 前缀 + 没停到是 error（U-31）', () => {
  it('★ 空 / 非字符串 agent_id ⇒ 报错（不是 success）', async () => {
    for (const v of ['', '   ', 123]) {
      const r = await subagentStopTool.run({ agent_id: v })
      expect(r.kind, `agent_id=${String(v)}`).toBe('error')
    }
  })

  it('★ 不存在 / 已非运行中 ⇒ **error 并说清**（修前是 success「不存在或已非运行中」）', async () => {
    const r = await subagentStopTool.run({ agent_id: 'subagent:不存在-xyz' })
    expect(r.kind, '★ 回 success 会让模型以为已经停了').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('不存在-xyz')
  })

  it('★ 带 `subagent:` 前缀与裸 id **同样解析**（前缀剥掉后去找）', async () => {
    // 两个都指向同一个不存在的 id ⇒ 报错里点名的 id 应当一致（说明前缀被剥掉了，不是当成另一个 id）
    const a = await subagentStopTool.run({ agent_id: 'chr-9' })
    const b = await subagentStopTool.run({ agent_id: 'subagent:chr-9' })
    expect(a.kind).toBe('error')
    expect(b.kind).toBe('error')
    if (a.kind === 'error' && b.kind === 'error') {
      // **两条消息必须逐字相同**：前缀被剥掉后找的是同一个 id。只差一层 `subagent:` 的字符串
      // 也能让 `toContain('chr-9')` 通过 —— 那种判据钉不住「剥前缀」这件事实（变异实测变绿）。
      expect(b.message, '★ 带前缀与裸 id 应当解析成同一个 id').toBe(a.message)
      expect(b.message).toContain('没有 id 为 chr-9')
    }
  })
})

// **`U-31` 第二轮对抗审查**：`monitor` 的两个声明**没有任何判据**——摘掉 `pathScoped`
// （它此前连路径门都不走）或摘掉 `cwdScoped` 都不会红。
describe('[AC-56] monitor 的路径基准与声明门（U-31）', () => {
  it('★ 结构门：声明了 `pathScoped` 与 `cwdScoped`', () => {
    const t = createMonitorTool({ cwd: tmpdir() })
    expect(t.pathScoped, '★ 没有 pathScoped ⇒ 路径前缀限制（--allow-dir）对它不生效').toBe(true)
    expect(t.cwdScoped, '★ 没有 cwdScoped ⇒ 拿不到会话工作目录，相对路径会按进程 cwd 解析').toBe(true)
  })

  it('★ 注入的会话工作目录**优先于** `opts.cwd`（两者不同时要跟注入的走）', async () => {
    const 会话 = mkdtempSync(join(tmpdir(), 'daluo-mon-a-'))
    清理.push(会话)
    const 别的 = mkdtempSync(join(tmpdir(), 'daluo-mon-b-'))
    清理.push(别的)
    const 目标 = join(会话, '目标.txt')
    writeFileSync(目标, 'x')
    // 相对路径 + 注入会话目录 ⇒ 应当监视 会话/目标.txt（不是 别的/目标.txt）
    const r = await createMonitorTool({ cwd: 别的 }).run({ path: '目标.txt', timeoutMs: 80, cwd: 会话 })
    expect(r.kind, `★ 没跟注入的会话目录走：${String((r as { message?: string }).message ?? '')}`).toBe('success')
    if (r.kind === 'success') expect(String(r.output)).toContain('没有变化')
  })
})
