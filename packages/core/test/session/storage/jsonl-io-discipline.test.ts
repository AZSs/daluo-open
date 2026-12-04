/**
 * JSONL 落盘纪律（`spec/jsonl-io-discipline.md`；`G3-30` 余两件 + `G3-09`）。
 *
 * 钉的是**形态**而不是文本：一次 append 到底写了几次盘、失败时回滚没回滚、句柄关没关。
 * 手法（两版实测后的结论）：`node:fs/promises` **不导出** `FileHandle`，且 `write`/`stat`/`sync`/`truncate`
 * 在**原型**上、而 `close` 是**每个句柄实例自己的属性**（原型补丁拦不到 close）
 * ⇒ 统一改为**包一层 `open`**：返回句柄的代理，在代理上计数 + 注入故障。不 mock 其余导出（原样透传）。
 * 账本与故障用 `vi.hoisted` 提前建好（`vi.mock` 的工厂会在 import 之前跑，引用普通 `const` 会 TDZ）。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { appendEventLine, loadEventLines } from '../../../src/session/storage/log-io.ts'
import {
  appendEvent,
  appendEvents,
  loadEventsDetailed,
  serializeEvent,
} from '../../../src/session/storage/jsonl.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'

/** 故障注入：值 = 第 n 次调用（1-based）触发。 */
interface 故障 {
  /** `write` 调用前抛（一个字节都没落盘）。 */
  写前抛?: number
  /** `write` **落盘之后**抛（用来验「回滚真的把字节撤了」）。 */
  写后抛?: number
  /** 第 n 次 `write` **只落一半字节**并如实返回偏小的 `bytesWritten`（模拟磁盘满/被信号打断）。 */
  短写?: number
  /** 第 n 次 `write` 一个字节都不落、返回 `bytesWritten: 0`（磁盘真满了）。 */
  零写?: number
  同步?: number
  状态?: number
  截断?: number
}

const 共享 = vi.hoisted(() => ({
  /** 账本：一次测试一份，`beforeEach` 重置。 */
  账: { 写: [] as string[], 关闭: 0, 状态: 0, 同步: 0, 截断: 0 },
  故障: {} as {
    写前抛?: number
    写后抛?: number
    短写?: number
    零写?: number
    同步?: number
    状态?: number
    截断?: number
  },
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const 真 = await importOriginal<typeof import('node:fs/promises')>()
  const 记账 = (键: string, 值: unknown, 目标: object) =>
    async (...实参: unknown[]) => {
      const 调用 = 值 as (...a: unknown[]) => unknown
      if (键 === 'write') {
        共享.账.写.push(String(实参[0]))
        const n = 共享.账.写.length
        if (共享.故障.写前抛 === n) throw new Error('注入：写失败')
        if (共享.故障.零写 === n) return { bytesWritten: 0, buffer: '' }
        if (共享.故障.短写 === n && typeof 实参[0] === 'string') {
          // 只落一半（按字符切，与 Node 对 string 的分块语义同量级），并**如实**返回偏小的 bytesWritten
          const 全 = 实参[0]
          const 半 = 全.slice(0, Math.max(1, Math.floor(全.length / 2)))
          const r = (await 调用.apply(目标, [半, ...实参.slice(1)])) as { bytesWritten: number }
          return { bytesWritten: r.bytesWritten, buffer: 半 }
        }
        const r = await 调用.apply(目标, 实参)
        if (共享.故障.写后抛 === n) throw new Error('注入：写失败')
        return r
      }
      if (键 === 'sync' || 键 === 'stat' || 键 === 'truncate') {
        if (键 === 'sync') 共享.账.同步 += 1
        if (键 === 'stat') 共享.账.状态 += 1
        if (键 === 'truncate') 共享.账.截断 += 1
        const 次数 = 键 === 'sync' ? 共享.账.同步 : 键 === 'stat' ? 共享.账.状态 : 共享.账.截断
        const 阈值 = 键 === 'sync' ? 共享.故障.同步 : 键 === 'stat' ? 共享.故障.状态 : 共享.故障.截断
        if (阈值 !== undefined && 次数 >= 阈值) {
          throw new Error(键 === 'sync' ? '注入：同步失败' : 键 === 'stat' ? '注入：状态失败' : '注入：截断失败')
        }
        return 调用.apply(目标, 实参)
      }
      if (键 === 'close') 共享.账.关闭 += 1
      return 调用.apply(目标, 实参)
    }

  return {
    ...真,
    open: async (...参数: unknown[]) => {
      const 句柄 = await (真.open as unknown as (...a: unknown[]) => Promise<object>)(...参数)
      return new Proxy(句柄, {
        get(目标, 键, 接收者) {
          const 值 = Reflect.get(目标, 键, 接收者) as unknown
          if (typeof 键 !== 'string' || typeof 值 !== 'function') return 值
          return 记账(键, 值, 目标)
        },
      })
    },
  }
})

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-jsonl-io-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  共享.故障 = {}
  共享.账 = { 写: [], 关闭: 0, 状态: 0, 同步: 0, 截断: 0 }
})

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 版本头行的字面形态（两条路径共用同一份生成，本文件据此断言落盘内容）。 */
const 版本头 = '{"$daluoFormat":1}\n'
const 记忆行 = (seq: number) => JSON.stringify({ seq, type: 'x' }) + '\n'

const 事件1: SessionEvent = { sessionId: 's1', seq: 1, ts: '2026-10-12T00:00:00.000Z', type: 'session/created' }
const 事件2: SessionEvent = { sessionId: 's1', seq: 2, ts: '2026-10-12T00:00:01.000Z', type: 'message/user', content: 'hi' }
const 事件3: SessionEvent = { sessionId: 's1', seq: 3, ts: '2026-10-12T00:00:02.000Z', type: 'message/user', content: 'yo' }

const 记忆解析 = (raw: Record<string, unknown>) => {
  if (raw.seq === undefined) throw new Error('缺 seq')
  return raw
}

describe('落盘形态：一次 append = 一次 write（版本头与 torn-tail 分隔换行并入同一 payload）', () => {
  it('★ 会话日志：空文件首行 ⇒ 恰一次 write，且版本头与事件在**同一次**里', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await appendEvent(file, 事件1)
    expect(共享.账.写).toHaveLength(1)
    expect(共享.账.写[0]).toBe(版本头 + serializeEvent(事件1))
  })

  it('★ 记忆 / 工作区日志（appendEventLine）：空文件首行 ⇒ 恰一次 write', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await appendEventLine(file, 记忆行(1))
    expect(共享.账.写).toHaveLength(1)
    expect(共享.账.写[0]).toBe(版本头 + 记忆行(1))
  })

  it('记忆 / 工作区日志：有内容且末字节是换行 ⇒ 恰一次 write（不多写分隔行）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, 版本头 + 记忆行(1), 'utf8')
    await appendEventLine(file, 记忆行(2))
    expect(共享.账.写).toHaveLength(1)
    expect(共享.账.写[0]).toBe(记忆行(2))
  })

  it('★ torn tail（末字节无换行）：分隔换行与事件在**同一次** write 里', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, 版本头 + '{"seq":1,"ty', 'utf8')
    await appendEventLine(file, 记忆行(2))
    expect(共享.账.写).toHaveLength(1)
    expect(共享.账.写[0]).toBe('\n' + 记忆行(2))
  })

  it('会话日志 torn tail ⇒ 恰一次 write（与记忆侧同形）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, 版本头 + '{"sessionId":"s1","seq', 'utf8')
    await appendEvent(file, 事件2)
    expect(共享.账.写).toHaveLength(1)
  })

  it('★ 批量 appendEvents 三行 ⇒ 恰一次 write（防将来「改回逐条」）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await appendEvents(file, [事件1, 事件2, 事件3])
    expect(共享.账.写).toHaveLength(1)
  })
})

describe('失败路径：回滚到写前 size + 失败必关句柄（G3-09 的两条 + 句柄纪律）', () => {
  it('★ 写失败（字节已落盘后才报错）⇒ 回滚到写前 size，一个字都不留（记忆侧）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, 版本头 + 记忆行(1), 'utf8')
    const 原样 = await readFile(file, 'utf8')
    共享.故障 = { 写后抛: 1 }
    await expect(appendEventLine(file, 记忆行(2))).rejects.toThrow('注入：写失败')
    expect(await readFile(file, 'utf8')).toBe(原样)
  })

  it('★ 写失败 ⇒ 回滚到写前 size（会话侧，同一性质）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, 版本头 + serializeEvent(事件1), 'utf8')
    const 原样 = await readFile(file, 'utf8')
    共享.故障 = { 写后抛: 1 }
    await expect(appendEvent(file, 事件2)).rejects.toThrow('注入：写失败')
    expect(await readFile(file, 'utf8')).toBe(原样)
  })

  it('★ sync 失败（write 已成功）⇒ 同样回滚到写前 size（写出去的字节被撤回）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, 版本头 + serializeEvent(事件1), 'utf8')
    const 原样 = await readFile(file, 'utf8')
    共享.故障 = { 同步: 1 }
    await expect(appendEvent(file, 事件2)).rejects.toThrow('注入：同步失败')
    expect(await readFile(file, 'utf8')).toBe(原样)
  })

  it('★ 回滚自身失败（truncate 抛）⇒ 仍抛**原始写错误**，不是回滚错误', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, 版本头 + 记忆行(1), 'utf8')
    共享.故障 = { 写后抛: 1, 截断: 1 }
    await expect(appendEventLine(file, 记忆行(2))).rejects.toThrow('注入：写失败')
  })

  it('★ open 成功后 stat 抛 ⇒ 句柄必须被关闭（记忆侧）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, 版本头 + 记忆行(1), 'utf8')
    共享.故障 = { 状态: 1 }
    await expect(appendEventLine(file, 记忆行(2))).rejects.toThrow('注入：状态失败')
    expect(共享.账.关闭).toBe(1)
  })

  it('★ open 成功后 stat 抛 ⇒ 句柄必须被关闭（会话侧）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, 版本头 + serializeEvent(事件1), 'utf8')
    共享.故障 = { 状态: 1 }
    await expect(appendEvent(file, 事件2)).rejects.toThrow('注入：状态失败')
    expect(共享.账.关闭).toBe(1)
  })

  it('成功路径：close 恰一次（不双关）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await appendEvent(file, 事件1)
    expect(共享.账.关闭).toBe(1)
  })

  it('身份不符（外部改动）⇒ 拒写、不误截断、且 close 恰一次', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, 版本头 + serializeEvent(事件1), 'utf8')
    const 身份 = { dev: 0, ino: 0, size: 0 } // 必然不符
    await expect(appendEvent(file, 事件2, 身份)).rejects.toThrow(/已被外部改动/)
    expect(共享.账.写).toHaveLength(0)
    expect(共享.账.截断).toBe(0)
    expect(共享.账.关闭).toBe(1)
  })
})

describe('读侧容忍边界：两条读路径逐条一致（防漂移）', () => {
  /** 把「容忍 / fail loud」归成闭集，两条路径才好逐条对账。 */
  async function 会话侧结论(file: string): Promise<string> {
    try {
      const { events } = await loadEventsDetailed(file)
      return `容忍:${events.length}`
    } catch (error) {
      return /corrupt/.test(String(error)) ? '抛:corrupt' : `抛:其他(${String(error)})`
    }
  }
  async function 记忆侧结论(file: string): Promise<string> {
    try {
      const events = await loadEventLines(file, 记忆解析, { label: 'parity' })
      return `容忍:${events.length}`
    } catch (error) {
      return /corrupt/.test(String(error)) ? '抛:corrupt' : `抛:其他(${String(error)})`
    }
  }
  /** 同一语料的两份书写：只把「合法那条事件」换成各自的合法形态，损坏部分逐字相同。 */
  async function 两份文件(): Promise<[string, string]> {
    return [join(await tempDir(), 's.jsonl'), join(await tempDir(), 'memory.jsonl')]
  }

  it('★ 语料一：末行写一半（有完整事件作锚）⇒ 两条路径都容忍，且都只丢那一行', async () => {
    const [会话, 记忆] = await 两份文件()
    await writeFile(会话, 版本头 + serializeEvent(事件1) + '{"sessionId":"s1","seq', 'utf8')
    await writeFile(记忆, 版本头 + 记忆行(1) + '{"seq":2,"ty', 'utf8')
    const 甲 = await 会话侧结论(会话)
    const 乙 = await 记忆侧结论(记忆)
    expect(甲).toBe('容忍:1')
    expect(乙).toBe('容忍:1')
    expect(甲).toBe(乙)
  })

  it('★ 语料二：**中间行**损坏（前后都有完整行）⇒ 两条路径都 fail loud', async () => {
    const [会话, 记忆] = await 两份文件()
    await writeFile(会话, 版本头 + serializeEvent(事件1) + '{ 这不是 JSON\n' + serializeEvent(事件2), 'utf8')
    await writeFile(记忆, 版本头 + 记忆行(1) + '{ 这不是 JSON\n' + 记忆行(3), 'utf8')
    const 甲 = await 会话侧结论(会话)
    const 乙 = await 记忆侧结论(记忆)
    expect(甲).toBe('抛:corrupt')
    expect(乙).toBe('抛:corrupt')
    expect(甲).toBe(乙)
  })

  it('★ 语料三：末行 JSON 合法但 schema 非法 ⇒ 两条路径都 fail loud（脏数据 ≠ 崩溃残行）', async () => {
    const [会话, 记忆] = await 两份文件()
    await writeFile(会话, 版本头 + serializeEvent(事件1) + '{"nope":1}\n', 'utf8')
    await writeFile(记忆, 版本头 + 记忆行(1) + '{"nope":1}\n', 'utf8')
    const 甲 = await 会话侧结论(会话)
    const 乙 = await 记忆侧结论(记忆)
    expect(甲).toBe('抛:corrupt')
    expect(乙).toBe('抛:corrupt')
    expect(甲).toBe(乙)
  })
})

/**
 * 短写（2026-12-04 外部只读审计 `session-truth.md` 第 1 条）。
 *
 * `handle.write` 的返回值原来**被整个丢掉**：`await handle.write(payload)` 之后直接 `sync()` +
 * `success = true`。而 POSIX 的 `write(2)` 允许**少写**（磁盘满、被信号打断、写入量超过单次上限），
 * Node 不替调用方重试 —— 于是「写了一半」被当成「写成功」：残行进了日志，回滚也不触发，
 * 下次加载才发现末行是半截，而那时**已经没法恢复那一行**。
 *
 * 这条用例让第 1 次 write 只落一半字节并**如实**返回偏小的 `bytesWritten`（真机的形状），
 * 断言：① 整批内容最终完整落盘（循环补齐）；② 不误触回滚。
 */
describe('短写：按返回值补写，不把「写了一半」当成功', () => {
  it('★ 第 1 次 write 只落一半 ⇒ 继续写完，文件内容完整、不回滚', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'events.jsonl')
    共享.故障.短写 = 1
    await appendEvents(文件, [事件1])
    const 文本 = await readFile(文件, 'utf8')
    // 版本头 + 完整事件行都在（改前：只剩前半截，且被当成成功）
    expect(文本).toBe(版本头 + serializeEvent(事件1))
    expect(共享.账.截断, '短写不是失败，不该走回滚').toBe(0)
    const 回读 = await loadEventsDetailed(文件)
    expect(回读.events.map((e) => e.seq)).toEqual([1])
  })
})

describe('短写的反面：一个字节都写不下去 ⇒ 抛错并回滚（不许静默成功）', () => {
  it('★ write 返回 0 ⇒ 抛错、回滚截断、文件里没有半截行', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'events.jsonl')
    await appendEvents(文件, [事件1])
    const 写前 = await readFile(文件, 'utf8')
    共享.账.写 = [] // 故障按「第 n 次 write」计数，这里重新起算
    共享.故障.零写 = 1
    await expect(appendEvents(文件, [事件2])).rejects.toThrow(/写入返回 0 字节/)
    expect(共享.账.截断, '必须走回滚').toBeGreaterThan(0)
    expect(await readFile(文件, 'utf8'), '回滚到写前的内容，一个字节都没多').toBe(写前)
  })
})
