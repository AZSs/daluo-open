import { describe, expect, it } from 'vitest'

import { createSubtaskBoard, type SubtaskDeps } from '../src/subtask.ts'

/**
 * `/subtask`：把当前对话派给**后台 fork**（`X-04`，spec/subtask.md）。
 *
 * 判据钉四件事：①**先 fork 再跑**（fork 失败就什么都不该发生）；②状态机（running → done/failed/stopped）；
 * ③`停` 真能中断、且停不了时说清为什么；④失败**可见**（不静默）。
 */
function 造依赖(over: Partial<SubtaskDeps> = {}): { deps: SubtaskDeps; 记录: { forks: { sourceFile: string; newFile: string }[]; 跑过: string[] } } {
  const 记录 = { forks: [] as { sourceFile: string; newFile: string; atSeq: number }[], 跑过: [] as string[] }
  const deps: SubtaskDeps = {
    logFile: '/w/.daluo/sessions/s-main.jsonl',
    cwd: '/w',
    造新文件: (_cwd, ts) => `/w/.daluo/sessions/s-${String(ts)}.jsonl`,
    // 最后自包含锚点（生产用 `selfContainedBoundaries`；判据给固定值，好在断言里看清传了什么）
    算锚点: async () => 42,
    fork: async (i) => { 记录.forks.push(i); return { sessionId: 's-child' } },
    跑: async (p) => { 记录.跑过.push(p.prompt); return { reply: '  \n做好了：改了 3 个文件' } },
    now: () => '2026-11-26T00:00:00.000Z',
    新id: () => 'st-1',
    ...over,
  }
  return { deps, 记录 }
}

describe('起一条子任务（AC-1 / AC-2）', () => {
  it('[AC-1] ★ 先 fork（源 = 当前会话日志）再跑；返回去向（会话 + 文件）', async () => {
    const { deps, 记录 } = 造依赖()
    const board = createSubtaskBoard(deps)
    const t = await board.起('把另一条路试一下')
    expect(记录.forks).toEqual([{
      sourceFile: '/w/.daluo/sessions/s-main.jsonl',
      newFile: expect.stringContaining('s-') as unknown as string,
      atSeq: 42,
    }])
    expect(t.会话).toBe('s-child')
    expect(t.文件).toContain('/w/.daluo/sessions/')
    // 后台：`起` 返回时 run 已在跑（不是等它跑完才返回）
    await Promise.resolve()
    expect(记录.跑过).toEqual(['把另一条路试一下'])
  })

  it('[AC-1] ★ fork 失败 ⇒ **什么都不发生**（不该先起 run、留下半截会话）', async () => {
    const { deps, 记录 } = 造依赖({ fork: async () => { throw new Error('目标日志已存在') } })
    const board = createSubtaskBoard(deps)
    await expect(board.起('x')).rejects.toThrow(/已存在/)
    expect(记录.跑过, '没 fork 成就不该跑').toEqual([])
    expect(board.列()).toContain('没有派过子任务')
  })

  it('[AC-2] ★ 状态机：running → done，结局取**回复首行**（去空白、截断）', async () => {
    let 放: (v: { reply: string }) => void = () => {}
    const { deps } = 造依赖({
      跑: async () => await new Promise<{ reply: string }>((r) => { 放 = r }),
    })
    const board = createSubtaskBoard(deps)
    const t = await board.起('做件事')
    expect(board.列()).toContain('[运行中]')
    放({ reply: '  \n做好了：改了 3 个文件' })
    await new Promise((r) => setTimeout(r, 0))
    expect(board.列()).toContain('[已完成]')
    expect(board.列()).toContain('做好了：改了 3 个文件')
    expect(t.id).toBe('st-1')
  }, 10_000)

  it('[AC-2] ★ 失败**可见**（结局写一句话，不静默吞）', async () => {
    const { deps } = 造依赖({ 跑: async () => { throw new Error('模型 401：key 无效') } })
    const board = createSubtaskBoard(deps)
    await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    expect(board.列()).toContain('[失败]')
    expect(board.列()).toContain('401')
  }, 10_000)
})

describe('列 / 停（AC-3 / AC-4）', () => {
  it('[AC-3] ★ 空列表给**可行动**的提示（不是空串）', () => {
    const { deps } = 造依赖()
    expect(createSubtaskBoard(deps).列()).toContain('/subtask')
  })

  it('[AC-4] ★ `停` 真中断：状态变「已停止」，且说清日志留着', async () => {
    let 收到信号: AbortSignal | undefined
    const { deps } = 造依赖({
      跑: async (p) => {
        收到信号 = p.signal
        return await new Promise<{ reply: string }>((_r, reject) => {
          p.signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      },
    })
    const board = createSubtaskBoard(deps)
    const t = await board.起('长活')
    expect(收到信号?.aborted).toBe(false)
    const 回执 = board.停(t.id)
    expect(回执).toContain('已请求停止')
    expect(收到信号?.aborted).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(board.列()).toContain('[已停止]')
    expect(board.列(), '日志留着（可 --resume）').toContain('s-')
  }, 10_000)

  it('[AC-4] ★ 停不存在的 / 已结束的 ⇒ **说清为什么**（不静默成功）', async () => {
    const { deps } = 造依赖({ 跑: async () => ({ reply: 'ok' }) })
    const board = createSubtaskBoard(deps)
    expect(board.停('nope')).toContain('没有子任务')
    const t = await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    expect(board.停(t.id)).toContain('没有可停的')
  }, 10_000)
})

/** `X-04` 的命令面（AC-5）：三个形态 + 空参数给用法 + 没能力时不注册。 */
describe('/subtask 命令（AC-5）', () => {
  it('[AC-5] ★ 三个形态：起 / list / stop；空参数给用法', async () => {
    const { createChatCommandRegistry } = await import('../src/chat.ts')
    const 记录: string[] = []
    const reg = createChatCommandRegistry({
      subtask: {
        起: async (p) => { 记录.push(`起:${p}`); return { id: 'st-1', 会话: 's-child', 文件: '/w/s-child.jsonl' } },
        列: () => '（空）',
        停: (id) => { 记录.push(`停:${id}`); return 'ok' },
      },
    })
    // 命令执行**必须**经过日志（run/done 两事件），所以这里起一份真内存日志
    const { EventLog } = await import('@daluo/core/internal')
    // 内存标签必须以 `memory:` 开头（裸字符串会被当成文件路径），且 `createInMemory` 是 async
    const log = await EventLog.createInMemory('memory:subtask-cmd-test')
    await log.append({ sessionId: 's-1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created', goalMode: false } as never)
    const 跑 = (line: string): Promise<string | undefined> => reg.execute(log, line)
    expect(await 跑('/subtask')).toContain('用法')
    expect(await 跑('/subtask list')).toContain('（空）')
    expect(await 跑('/subtask stop st-9')).toBe('ok')
    const 回执 = await 跑('/subtask 把另一条路试一下')
    expect(回执).toContain('已派给后台 fork')
    expect(回执, '要给出**去向**（会话 + 日志）').toContain('s-child')
    expect(记录).toEqual(['停:st-9', '起:把另一条路试一下'])
  })

  it('[AC-5] ★ 没注入 subtask 能力 ⇒ **不注册**（Web 面不该出现一条点了就报错的命令）', async () => {
    const { createChatCommandRegistry } = await import('../src/chat.ts')
    const reg = createChatCommandRegistry()
    expect(reg.list().some((c) => c.name === 'subtask')).toBe(false)
  })
})

/** 第一轮审查的回归判据（P0 abort 记成完成 / stop 前缀误判 / 非正常停止原因 / 截断）。 */
describe('审查回归（X-04）', () => {
  it('★ 真 runner 被 abort 时是**正常 resolve** ⇒ 状态必须是「已停止」，不是「已完成」', async () => {
    let 放: (v: { reply: string }) => void = () => {}
    const { deps } = 造依赖({
      // 模拟真实 runner 的「优雅停」：abort 之后 **resolve**（而不是 reject），回复是半截
      跑: async () => await new Promise<{ reply: string }>((r) => { 放 = r }),
    })
    const board = createSubtaskBoard(deps)
    const t = await board.起('长活')
    board.停(t.id)
    放({ reply: '半截回复' })
    await new Promise((r) => setTimeout(r, 0))
    expect(board.列(), 'abort 后正常返回也不能算完成').toContain('[已停止]')
  }, 10_000)

  it('★ 非正常停止原因要显示（`budget`/`waiting` 不是「做完了」）', async () => {
    const { deps } = 造依赖({ 跑: async () => ({ reply: '还没做完', stopReason: 'budget' }) })
    const board = createSubtaskBoard(deps)
    await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    expect(board.列()).toContain('停止原因：budget')
  }, 10_000)

  it('★ `stopover 做点事` **不是** stop 命令（前缀误判会让任务静默不起）', async () => {
    const { createChatCommandRegistry } = await import('../src/chat.ts')
    const 起过: string[] = []
    const reg = createChatCommandRegistry({
      subtask: {
        起: async (p) => { 起过.push(p); return { id: 'st-1', 会话: 's', 文件: '/f' } },
        列: () => '',
        停: (id) => { 起过.push(`停:${id}`); return '' },
      },
    })
    const { EventLog } = await import('@daluo/core/internal')
    const log = await EventLog.createInMemory('memory:subtask-stop-prefix')
    await log.append({ sessionId: 's-1', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created', goalMode: false } as never)
    await reg.execute(log, '/subtask stopover 看下这个')
    expect(起过, '要当成任务描述起一条，而不是停命令').toEqual(['stopover 看下这个'])
  })

  it('★ 长提示在 `list` 里截断（不把整段 prompt 铺满屏）', async () => {
    const { deps } = 造依赖({ 跑: async () => ({ reply: 'ok' }) })
    const board = createSubtaskBoard(deps)
    // `渲染行` 截的是 40 个字符 ⇒ 提示要**明显超过**它（中文按字符数算）
    await board.起('这是一段很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长的任务描述还要再长一些才能触发截断')
    const 行 = board.列().split('\n')[0]!
    expect(行).toContain('…')
    expect(行.length, '一行不该超过百来列').toBeLessThan(140)
  }, 10_000)
})

/** 第一轮审查补的判据：结局的取首行 / 截断（AC-2 里写着，必须有测试）。 */
describe('结局文本的口径（AC-2）', () => {
  it('★ 多行回复 ⇒ 只取**首个非空行**（不把整段铺进 list）', async () => {
    const { deps } = 造依赖({ 跑: async () => ({ reply: '\n\n第一行是结论\n第二行是细节\n第三行' }) })
    const board = createSubtaskBoard(deps)
    await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    const 行 = board.列()
    expect(行).toContain('第一行是结论')
    expect(行).not.toContain('第二行是细节')
  }, 10_000)

  it('★ 首行超 60 字 ⇒ 截断加省略号；错误超 120 字同样截断', async () => {
    const 长 = '很'.repeat(100)
    const { deps } = 造依赖({ 跑: async () => ({ reply: 长 }) })
    const board = createSubtaskBoard(deps)
    await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    const 行 = board.列()
    expect(行).toContain('…')
    expect(行.length, '不许把 100 字原样铺出来').toBeLessThan(160)
  }, 10_000)

  it('★ 错误原文超 120 字也截断（失败信息同样不该铺满屏）', async () => {
    const { deps } = 造依赖({ 跑: async () => { throw new Error('e'.repeat(200)) } })
    const board = createSubtaskBoard(deps)
    await board.起('x')
    await new Promise((r) => setTimeout(r, 0))
    const 行 = board.列()
    expect(行).toContain('[失败]')
    expect(行).toContain('…')
    expect(行.length).toBeLessThan(240)
  }, 10_000)
})

/** `生产子任务依赖`（真适配器）：注入 fake runner，验它**把继承来的入参原样转给 run**。 */
describe('生产适配器（X-04）', () => {
  it('★ 其余入参原样转给 runner.run；prompt/sessionId/logFile/signal 由 board 补', async () => {
    const { 生产子任务依赖 } = await import('../src/subtask.ts')
    const 见到: Record<string, unknown>[] = []
    const deps = 生产子任务依赖({
      cwd: '/w',
      logFile: '/w/main.jsonl',
      runner: {
        run: async (i: unknown) => {
          见到.push(i as Record<string, unknown>)
          return { reply: '好', stopReason: 'end' } as never
        },
      },
      其余入参: { pricing: { currency: 'CNY', models: {} }, toolResultsDir: '/w/tool-results' } as never,
      造新文件: () => '/w/s-child.jsonl',
    })
    // 直调「跑」这一层：验证继承面
    const r = await deps.跑({ prompt: '做件事', sessionId: 's-child', logFile: '/w/s-child.jsonl', signal: new AbortController().signal })
    expect(r.reply).toBe('好')
    expect(r.stopReason).toBe('end')
    expect(见到[0]).toMatchObject({
      prompt: '做件事', sessionId: 's-child', logFile: '/w/s-child.jsonl',
      pricing: { currency: 'CNY', models: {} }, toolResultsDir: '/w/tool-results',
    })
  })
})
