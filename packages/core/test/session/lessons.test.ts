import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { 失败签名, 归类, mineLessons } from '../../src/session/lessons.ts'

/**
 * 教训挖掘（`spec/tui.md` 刀75，`/lessons` 的数据面）。
 *
 * 这一片的判据刻意都落在**「挖得准不准」**上，而不是「函数跑通没」：
 *   · 只认硬失败（`output` 是 `{error}`）——软纪律没有失败信号，混进来越多越像在编教训；
 *   · **归一化后才归并**——同一条纪律在不同文件上重演，原文只有路径不同，不归一化就永远只有孤例；
 *   · **出现一次不算坑**（`minCount` 默认 2）——一次偶然不该写进规范；
 *   · 每条候选**三段齐全**且带得回证据（文件名 + seq）。
 *
 * 反例侧同样重要：坏文件/残尾**不许炸整次挖掘**（一个打不开的日志不该让面板空白），
 * 但它必须在 `scanned` 里**现形**（`sessionsSkipped`）——静默跳过等于虚报「本仓没坑」。
 */
const dirs: string[] = []
async function tempSessionsDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lessons-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const TS = '2026-10-20T00:00:00.000Z'

/** 造一份真会话日志：每条失败 = 一次 `tool-call` + 一条 `{error}` 结果（seq 单调由 EventLog 保证）。 */
async function 造会话(dir: string, name: string, 步: readonly { tool: string; 结果: unknown }[]): Promise<void> {
  const log = await EventLog.create(join(dir, name))
  await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'session/created' })
  let n = 0
  for (const s of 步) {
    const toolCallId = `c${++n}`
    await log.append({
      sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId, toolName: s.tool, input: {} }],
    })
    await log.append({ sessionId: 's1', seq: log.nextSeq(), ts: TS, type: 'tool/result', toolCallId, output: s.结果 })
  }
}

describe('失败签名（归并键）', () => {
  it('★ 只有路径不同的同一条纪律 ⇒ 同一个签名（否则永远是孤例）', () => {
    const a = 失败签名('edit 需先 read_file：/Users/me/proj/src/a.ts')
    const b = 失败签名('edit 需先 read_file：/Users/me/proj/packages/b.ts')
    expect(a).toBe(b)
    expect(a).toContain('需先 read_file')
    expect(a).not.toContain('/Users/me')
  })

  it('数字与十六进制也归一（体积/耗时/哈希不该把同一处坑拆成两条）', () => {
    expect(失败签名('文件过大（1234567 bytes > 262144）')).toBe(失败签名('文件过大（7654321 bytes > 262144）'))
    expect(失败签名('sha 3f9a2b1c 校验失败')).toBe(失败签名('sha 8e7d6c5b 校验失败'))
  })

  it('只取首行并截断（多行栈不打进面板）', () => {
    const s = 失败签名('boom\n  at a.ts:1\n  at b.ts:2')
    expect(s).toBe('boom')
    expect(失败签名('x'.repeat(200)).length).toBe(80)
  })
})

describe('归类与措辞（三段式：cue / lesson 都要是能对上号的）', () => {
  it('五类各自的 kind 与动作词', () => {
    const 目标 = 归类('goal: 尚未设定目标，先 create 再改文件', 'edit_file')
    expect(目标.kind).toBe('order')
    expect(目标.lesson).toContain('goal create')

    const 先读 = 归类('edit 需先 read_file：/x/y.ts', 'edit_file')
    expect(先读.kind).toBe('order')
    expect(先读.lesson).toContain('read_file')

    const 缺装 = 归类('grep 需安装 ripgrep（brew install ripgrep）', 'grep')
    expect(缺装.kind).toBe('env')
    expect(缺装.lesson).toContain('装')

    const 太大 = 归类('文件过大（1.2MB > 262144 bytes）', 'read_file')
    expect(太大.kind).toBe('size')
    expect(太大.lesson).toContain('offset')

    const 越界 = 归类('权限拒绝：bash 命令试图逃逸工作目录', 'bash')
    expect(越界.kind).toBe('permission')
    expect(越界.lesson).toContain('相对路径')
  })

  it('不认识的错误落 other，措辞仍是可执行动作（不是「请注意」）', () => {
    const r = 归类('socket hang up', 'WebFetch')
    expect(r.kind).toBe('other')
    expect(r.cue).toContain('WebFetch')
    expect(r.lesson).toContain('先读上一次的输出')
  })

  it('★ 顺序敏感：`权限拒绝` 里带路径也归 permission，不被路径/数字规则抢走', () => {
    expect(归类('权限拒绝：/etc/passwd 不在允许的工作目录', 'read_file').kind).toBe('permission')
  })
})

describe('mineLessons：归并与门槛', () => {
  it('★ 跨会话同签名归并：2 个会话各踩一次 ⇒ 一条候选（count 2 / sessions 2），证据带文件名与 seq', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/a.ts' } }])
    await 造会话(dir, 's-2.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/b.ts' } }])
    const r = await mineLessons(dir)
    expect(r.candidates).toHaveLength(1)
    const c = r.candidates[0]!
    expect(c.count).toBe(2)
    expect(c.sessions).toBe(2)
    expect(c.kind).toBe('order')
    expect(c.evidence.map((e) => e.file).sort()).toEqual(['s-1.jsonl', 's-2.jsonl'])
    // seq 指得回真事件：`session/created` 是 1，tool/result 是 3
    expect(c.evidence.map((e) => e.seq)).toEqual([3, 3])
    expect(c.evidence.every((e) => typeof e.error === 'string' && e.error !== '')).toBe(true)
    expect(r.scanned).toEqual({ files: 2, failures: 2, sessionsSkipped: 0 })
  })

  it('同一处只出现 1 次 ⇒ 不提案（一次偶然不该写成规范），但它仍计入 failures', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'bash', 结果: { error: '一次性故障' } }])
    const r = await mineLessons(dir)
    expect(r.candidates).toEqual([])
    expect(r.scanned.failures).toBe(1)
  })

  it('minCount 可放宽（出现 1 次也算）', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'bash', 结果: { error: '一次性故障' } }])
    const r = await mineLessons(dir, { minCount: 1 })
    expect(r.candidates.map((c) => c.signature)).toEqual(['一次性故障'])
  })

  it('★ 只认 `{error}` 硬失败：字符串 / `{ok:true}` / 空 error 一个都不算', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [
      { tool: 'bash', 结果: '全部通过' },
      { tool: 'bash', 结果: { output: '全部通过' } },
      { tool: 'bash', 结果: { error: '' } },
      { tool: 'bash', 结果: null },
    ])
    const r = await mineLessons(dir)
    expect(r.scanned.failures).toBe(0)
    expect(r.candidates).toEqual([])
  })

  it('工具名取自同一会话里那条 tool-call（拿不到就不编）', async () => {
    const dir = await tempSessionsDir()
    // 两处不同工具踩的是同一件事（本机没装 ripgrep）⇒ 同一签名，但证据里的工具名各自如实
    await 造会话(dir, 's-1.jsonl', [
      { tool: 'grep', 结果: { error: 'ripgrep 未安装（brew install ripgrep）' } },
      { tool: 'glob', 结果: { error: 'ripgrep 未安装（brew install ripgrep）' } },
    ])
    const r = await mineLessons(dir, { minCount: 2 })
    expect(r.candidates[0]!.evidence.map((e) => e.tool)).toEqual(['grep', 'glob'])
    expect(r.candidates[0]!.kind).toBe('env')
  })

  it('排序：跨会话数优先，`other` 兜底类排最后', async () => {
    const dir = await tempSessionsDir()
    // 一条只在 1 个会话里踩了 3 次的 other；一条在 2 个会话里各踩 1 次的 order
    await 造会话(dir, 's-1.jsonl', Array.from({ length: 3 }, () => ({ tool: 'WebFetch', 结果: { error: 'socket hang up' } })))
    await 造会话(dir, 's-2.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/a.ts' } }])
    await 造会话(dir, 's-3.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/b.ts' } }])
    const r = await mineLessons(dir)
    expect(r.candidates.map((c) => c.kind)).toEqual(['order', 'other'])
    expect(r.candidates[0]!.count).toBe(2)
    expect(r.candidates[1]!.count).toBe(3)
  })

  it('limit 与 maxEvidence 各自截断（面板一行放不下的东西不往上报）', async () => {
    const dir = await tempSessionsDir()
    for (let i = 0; i < 6; i += 1) {
      await 造会话(dir, `s-${i}.jsonl`, [
        { tool: 'edit_file', 结果: { error: `edit 需先 read_file：/p/${i}.ts` } },
        { tool: 'bash', 结果: { error: `未知失败 ${i}` } },
      ])
    }
    const r = await mineLessons(dir, { limit: 1, maxEvidence: 2 })
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0]!.evidence).toHaveLength(2)
    expect(r.candidates[0]!.count).toBe(6) // 截断只影响证据条数，不影响计数
  })

  it('maxFiles 按 mtime 取最近的（老账不把新坑挤掉）', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-old.jsonl', [{ tool: 'bash', 结果: { error: '旧坑' } }])
    await new Promise((r) => setTimeout(r, 12))
    await 造会话(dir, 's-new.jsonl', [{ tool: 'bash', 结果: { error: '新坑' } }])
    const r = await mineLessons(dir, { maxFiles: 1, minCount: 1 })
    expect(r.candidates.map((c) => c.signature)).toEqual(['新坑'])
    expect(r.scanned.files).toBe(1)
  })
})

describe('mineLessons：坏输入的容错（不许炸，也不许静默虚报）', () => {
  it('目录不存在 ⇒ 空报告（不是抛错）', async () => {
    const r = await mineLessons(join(await tempSessionsDir(), 'nope'))
    expect(r).toEqual({ candidates: [], scanned: { files: 0, failures: 0, sessionsSkipped: 0 } })
  })

  it('★ 残尾半行 ⇒ 前面的失败照挖（torn tail 不该让整份会话作废）', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/a.ts' } }])
    await 造会话(dir, 's-2.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/b.ts' } }])
    // 断在半行上（进程被杀）：追加一段没有换行的残片
    await writeFile(join(dir, 's-2.jsonl'), '{"sessionId":"s1","seq":9,"ty', { flag: 'a' })
    const r = await mineLessons(dir)
    expect(r.scanned.sessionsSkipped).toBe(0)
    expect(r.candidates[0]!.count).toBe(2)
  })

  it('★ 读不动的会话（未来格式版本）⇒ 计入 sessionsSkipped，且 files 只数真读进来的', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/a.ts' } }])
    await 造会话(dir, 's-2.jsonl', [{ tool: 'edit_file', 结果: { error: 'edit 需先 read_file：/p/b.ts' } }])
    // 新版本写的日志：本版本读不了（`loadEventsDetailed` 抛「需升级」）
    await writeFile(join(dir, 's-9.jsonl'), `${JSON.stringify({ $daluoFormat: 99 })}\n`, 'utf8')
    const r = await mineLessons(dir)
    expect(r.scanned.sessionsSkipped).toBe(1)
    expect(r.scanned.files).toBe(2)
    expect(r.candidates[0]!.count).toBe(2)
  })

  it('非 .jsonl 文件不扫（导出转写、临时文件不进挖掘面）', async () => {
    const dir = await tempSessionsDir()
    await 造会话(dir, 's-1.jsonl', [{ tool: 'bash', 结果: { error: '坑' } }])
    await writeFile(join(dir, 'export.md'), '# 导出的对话\n', 'utf8')
    await writeFile(join(dir, 'notes.txt'), '坑\n', 'utf8')
    const r = await mineLessons(dir)
    expect(r.scanned.files).toBe(1)
  })
})
