import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  SessionFormatUnsupportedError,
  TAIL_READ_CHUNK_BYTES,
  appendEvents,
  loadEvents,
  readTailEvents,
} from '../../../src/session/storage/jsonl.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'

/**
 * 反向扫描（`spec/session-log-inspect.md`，`G3-10`）：从文件尾读最近 N 条。
 *
 * 判据钉的是**读法**而不只是**读数**：文件尾读的最后一条，与全量读读出来的必须**逐字同源**
 * （版本头 / 校验和 / torn tail / 未知事件四条纪律一个都不能因为「只读尾部」而少）。
 * 而「不必全量加载」这条性质，只有在**比一块大**的文件上才看得出来（见第 4 条）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tail-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const S = 's1'
const TS = '2026-10-08T00:00:00.000Z'

function user(seq: number, content: string): SessionEvent {
  return { sessionId: S, seq, ts: TS, type: 'message/user', content }
}
function asst(seq: number, text: string): SessionEvent {
  return { sessionId: S, seq, ts: TS, type: 'message/assistant', content: [{ type: 'text', text }] }
}
/** 造一个会话日志文件（版本头由 appendEvents 自带）。 */
async function seed(name: string, events: readonly SessionEvent[]): Promise<string> {
  const file = join(await tempDir(), name)
  await appendEvents(file, events)
  return file
}
/** 1..n 的 user/assistant 交替事件。 */
function 序列(n: number): SessionEvent[] {
  return Array.from({ length: n }, (_, i) => (i % 2 === 0 ? user(i + 1, `问 ${i + 1}`) : asst(i + 1, `答 ${i + 1}`)))
}
/**
 * 往文件里插一行原始文本（用于造损坏行 / 未知事件行）。
 * `split('\n')` 的末尾恒是空串（文件以 `\n` 收尾），故落点收在它**之前**——保证插完仍以 `\\n` 收尾。
 */
async function 插行(file: string, at: number, line: string): Promise<void> {
  const lines = (await readFile(file, 'utf8')).split('\n')
  lines.splice(Math.min(at, lines.length - 1), 0, line)
  await writeFile(file, lines.join('\n'), 'utf8')
}

/**
 * 断言式取用：**先断言「没抛」**，再把结果交给调用方。
 *
 * 为什么必须这样：裸 `await readTailEvents(...)` 在被测代码抛错时，异常会**逃出测试**（vitest 报的是
 * `Error:` 而非 `AssertionError`）——那就分不清「判据抓住了人」与「代码崩了」。变异验证把这条逼出来了：
 * M2 / M3 / M5 / M9 四条首版都是「退出码 1、目标跑过、但没有 AssertionError」，正是这个形态。
 * 先过一次 `resolves` 之后，rejection 就变成断言失败（`promise rejected "…" instead of resolving`）。
 */
async function 尾部(p: Promise<readonly SessionEvent[]>): Promise<readonly SessionEvent[]> {
  await expect(p).resolves.toBeDefined()
  return p
}

/**
 * **错误行号必须是绝对行号**（2026-11-25 真机）：`取尾部事件` 给的是「窗口内」的 1-based 行号——
 * 长文件里它把第 84 行报成第 12 行，用户照它去修只会改错行。修法：错误路径上付一次全量扫描，
 * 把行号校正成文件内的绝对值（正常读不受影响）。
 */
describe('readTailEvents 的错误定位（绝对行号）', () => {
  it('★ 坏的中间行在很后面 ⇒ 报的是**文件内**行号，不是窗口内行号', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    // 80 条事件 + 版本头 ⇒ 事件 i 在第 i+1 行；把第 70 条（= 第 71 行）改成内容与校验和不符
    const events = Array.from({ length: 80 }, (_, i) => user(i + 1, `第 ${i + 1} 条`))
    await appendEvents(file, events)
    const lines = (await readFile(file, 'utf8')).split('\n')
    lines[70] = lines[70]!.replace('"content":"第 70 条"', '"content":"被改过"')
    await writeFile(file, lines.join('\n'), 'utf8')
    await expect(readTailEvents(file, 3)).rejects.toThrow(/:71:/)
  })
})

describe('readTailEvents（G3-10 反向扫描）', () => {
  it('★ 最近 N 条：取尾部 5 条，且按**文件顺序**返回（最早在前）', async () => {
    const file = await seed('tail.jsonl', 序列(12))
    const events = await 尾部(readTailEvents(file, 5))
    expect(events.map((e) => e.seq)).toEqual([8, 9, 10, 11, 12])
    // 与全量读的最后 5 条**逐字一致**（同源，不是「另一套读法」）
    const all = await loadEvents(file)
    expect(events).toEqual(all.slice(-5))
  })

  it('不足 N 条 ⇒ 全给（不报错、不补空）', async () => {
    const file = await seed('few.jsonl', 序列(3))
    expect((await 尾部(readTailEvents(file, 10))).map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('★ `n` 非法（0 / 负数 / 小数 / NaN）⇒ RangeError（fail loud，不许静默返回空）', async () => {
    const file = await seed('bad-n.jsonl', 序列(3))
    for (const n of [0, -1, 1.5, Number.NaN]) {
      await expect(readTailEvents(file, n), `n=${String(n)} 应当拒`).rejects.toThrow(RangeError)
    }
  })

  it('★★ 不必全量加载：中部有损坏行，读尾部照样返回（说明它没读中间）', async () => {
    // 2000 条 ≈ 200 KB > 一块（64 KiB）⇒ 「只读尾部」与「全量读」在这里才分得开
    const file = await seed('big.jsonl', 序列(2000))
    await 插行(file, 5, '{"broken":') // 埋在前部（远离尾部窗口）
    // 对照组：损坏行确实在文件里 —— 全量读会 fail loud（若本片的读法其实是全量，这条就会红）
    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
    expect((await 尾部(readTailEvents(file, 3))).map((e) => e.seq)).toEqual([1998, 1999, 2000])
  })

  it('★ 跨块的长行：末条载荷远大于一块 ⇒ 连同行首一起完整读出（不被块边界截断）', async () => {
    const 长 = 'x'.repeat(TAIL_READ_CHUNK_BYTES * 3)
    const file = await seed('long.jsonl', [user(1, '前一条'), asst(2, 长)])
    expect(await 尾部(readTailEvents(file, 2))).toEqual([user(1, '前一条'), asst(2, 长)])
  })

  it('★ 窗口内的行级校验和照样校验：内容被外部改过（JSON 仍合法）⇒ fail loud', async () => {
    const file = await seed('tampered.jsonl', 序列(3))
    const text = await readFile(file, 'utf8')
    // 改**最后**一条（在窗口内）：把 user 改成 assistant 是 schema 合法的，但校验和对不上
    await writeFile(file, text.replace('"type":"message/user","content":"问 3"', '"type":"message/user","content":"问 叁"'), 'utf8')
    await expect(readTailEvents(file, 1)).rejects.toThrow(/事件校验和不匹配/)
  })

  it('torn tail：末行写一半 ⇒ 丢弃残行、返回其前的事件、`onTruncated` 告知', async () => {
    const file = await seed('torn.jsonl', 序列(3))
    await writeFile(file, (await readFile(file, 'utf8')) + '{"sessionId":"s1","seq":4,"ts"', 'utf8')
    const onTruncated = vi.fn()
    const events = await 尾部(readTailEvents(file, 5, { onTruncated }))
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(onTruncated).toHaveBeenCalledTimes(1)
  })

  it('★ 多轮窗口不会把同一次残行**重复告知**（回调恰好一次）', async () => {
    // 2000 条 ≈ 200 KB：读 n=1500 必须扩多块。窗口每轮都从头重扫这批行 ⇒
    // 「告知」若跟着扫描走，用户会看到同一件事被报好几遍（这条钉的是收口在窗口定稿后）。
    const file = await seed('multiround.jsonl', 序列(2000))
    await writeFile(file, (await readFile(file, 'utf8')) + '{"half"', 'utf8')
    const onTruncated = vi.fn()
    const events = await 尾部(readTailEvents(file, 1500, { onTruncated }))
    expect(events).toHaveLength(1500)
    expect(events.map((e) => e.seq)[0]).toBe(501) // 2000 − 1500 + 1
    expect(onTruncated).toHaveBeenCalledTimes(1)
  })

  it('只有版本头的文件 ⇒ []（版本头不是事件）', async () => {
    const file = join(await tempDir(), 'head-only.jsonl')
    await writeFile(file, '{"$daluoFormat":1}\n', 'utf8')
    expect(await 尾部(readTailEvents(file, 5))).toEqual([])
  })

  it('超版本头 ⇒ throw「需升级」', async () => {
    const file = join(await tempDir(), 'future-format.jsonl')
    await writeFile(file, '{"$daluoFormat":99}\n' + JSON.stringify(user(1, 'a')) + '\n', 'utf8')
    await expect(readTailEvents(file, 1)).rejects.toThrow(/format version 99/)
  })

  it('★ 未知事件：标 `ignorable` 的跳过 + `onIgnored`、不占 n；未标的 ⇒ 具名拒绝', async () => {
    const file = await seed('unknown.jsonl', 序列(2))
    const ignorable = JSON.stringify({ sessionId: S, seq: 3, ts: TS, type: 'future/thing', ignorable: true })
    await 插行(file, 9999, ignorable)
    const onIgnored = vi.fn()
    const events = await 尾部(readTailEvents(file, 2, { onIgnored }))
    expect(events.map((e) => e.seq)).toEqual([1, 2]) // ignorable 不占名额
    expect(onIgnored).toHaveBeenCalledTimes(1)
    expect(onIgnored.mock.calls[0]?.[0]).toMatchObject({ type: 'future/thing' })

    const file2 = await seed('unknown2.jsonl', 序列(2))
    await 插行(file2, 9999, JSON.stringify({ sessionId: S, seq: 3, ts: TS, type: 'future/thing' }))
    await expect(readTailEvents(file2, 2)).rejects.toThrow(SessionFormatUnsupportedError)
  })

  it('seq 严格递增：尾部两行倒序 ⇒ fail loud（窗口内不看 +1，但必须递增）', async () => {
    const file = join(await tempDir(), 'out-of-order.jsonl')
    await writeFile(
      file,
      '{"$daluoFormat":1}\n' + JSON.stringify(user(2, '后')) + '\n' + JSON.stringify(user(1, '先')) + '\n',
      'utf8',
    )
    await expect(readTailEvents(file, 2)).rejects.toThrow(/seq 非递增/)
  })

  it('ENOENT / 空文件 ⇒ []（与 `loadEvents` 对「新会话」的宽容同口径）', async () => {
    const dir = await tempDir()
    expect(await 尾部(readTailEvents(join(dir, 'nope.jsonl'), 5))).toEqual([])
    const empty = join(dir, 'empty.jsonl')
    await writeFile(empty, '', 'utf8')
    expect(await 尾部(readTailEvents(empty, 5))).toEqual([])
  })
})
