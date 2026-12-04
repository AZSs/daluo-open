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
import { truncateForRollback } from '../../../src/session/storage/rollback.ts'
import {
  appendEvent,
  appendEvents,
  loadEventsDetailed,
  serializeEvent,
  写完全,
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
        if (共享.故障.短写 === n) {
          // 只落一半，并**如实**返回偏小的 bytesWritten（真机在磁盘满/被信号打断时就是这个形状）。
          // 支持 Buffer（`写完全` 在 Buffer 上推进，见「字节/码元混用」那条判据）。
          const 全 = 实参[0]
          const 半 =
            typeof 全 === 'string' ? 全.slice(0, Math.max(1, Math.floor(全.length / 2)))
              : (全 as Buffer).subarray(0, Math.max(1, Math.floor((全 as Buffer).length / 2)))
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

/**
 * 字节 / 码元混用（2026-12-04 第三轮对抗自查抓到的真 bug，出在上一笔修复里）。
 *
 * 第一版 `写完全` 是 `数据.slice(已写)` + `已写 += bytesWritten` —— 拿**字节数**当**UTF-16 码元**索引。
 * 纯 ASCII 时两者相等，所以上一笔的两条判据全绿；一遇中文就静默丢尾巴。
 *
 * 判据**直接打 `写完全`**，用伪句柄把「落几个字节」钉死：走集成路径测不出来——`appendEvents` 的批次里
 * 字节/码元的错位恰好可能自愈（首轮按码元切一半、`已写` 记成字节数，二者错位量刚好落回同一个字符边界），
 * 实测旧实现在那条集成用例上是**绿**的，所以那层判据不能当数。
 */
describe('写完全：字节与码元不能用两把尺子', () => {
  it('★ 含中文的数据短写后仍完整落盘（改前：按码元推进，尾巴丢失）', async () => {
    const 数据 = '中文内容，一个字符三字节\n'
    const 段: Buffer[] = []
    let 轮 = 0
    // 伪句柄：每次**按字节**只落一半（真机磁盘满时的形状），并如实返回 bytesWritten
    const 句柄 = {
      // 同时收 string 与 Buffer：旧实现传的是**按码元切**的字符串，要让它照样能跑，
      // 这样红的原因才是「丢尾巴」，而不是「类型对不上」。
      write: async (d: Buffer | string) => {
        轮 += 1
        const 全 = typeof d === 'string' ? Buffer.from(d, 'utf8') : Buffer.from(d)
        const 半 = 全.subarray(0, Math.max(1, Math.floor(全.length / 2)))
        段.push(Buffer.from(半)) // 按字节累积（真机也是字节串起来，不会替你按字符对齐）
        return { bytesWritten: 半.length }
      },
    }
    await 写完全(句柄 as never, 数据)
    const 落 = Buffer.concat(段).toString('utf8')
    expect(落, '一个字节都不许丢').toBe(数据)
    expect(Buffer.byteLength(落)).toBe(Buffer.byteLength(数据))
    expect(轮, '每次只落一半 ⇒ 必须多轮').toBeGreaterThan(1)
  })
})

/**
 * 短写修复**必须覆盖每一处落盘入口**（2026-12-04 第三轮对抗）。
 *
 * 上一笔只改了 `jsonl.ts` 的 `appendLines`，而 `log-io.ts` 的 `appendEventLine` 是**另一次**独立实现
 * （记忆 / 工作区 / workflow 三类真相日志都走它），它同样把 `write` 的返回值丢掉了。
 * 这条判据钉的就是「同一个病不许只治一半」。
 */
describe('appendEventLine：同一落盘纪律（短写不许报成功）', () => {
  it('★ 短写后仍要写全整行，且不回滚', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'memory.jsonl')
    const 行 = JSON.stringify({ seq: 1, 内容: '中文记忆条目' })
    共享.故障.短写 = 1
    await appendEventLine(文件, 行)
    expect(await readFile(文件, 'utf8')).toBe(版本头 + 行)
    expect(共享.账.截断, '短写不是失败').toBe(0)
  })

  it('★ write 返回 0 ⇒ 抛错并回滚（与 jsonl 同一条）', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'memory.jsonl')
    await appendEventLine(文件, JSON.stringify({ seq: 1 }))
    const 写前 = await readFile(文件, 'utf8')
    共享.账.写 = []
    共享.故障.零写 = 1
    await expect(appendEventLine(文件, JSON.stringify({ seq: 2 }))).rejects.toThrow(/写入返回 0 字节/)
    expect(await readFile(文件, 'utf8')).toBe(写前)
  })
})

/**
 * 回滚不许吃掉别人的行（`2026-12-04` 第四轮对抗）。
 *
 * 短写修复让「写一半 ⇒ 回滚」真的会发生，于是回滚从「几乎不触发」变成热点路径，旧问题暴露：
 * `appendEventLine`（workflow 注册表那一族）**没有串行化**，若在我们失败与回滚之间另一个写者追加了
 * 一整行，无条件 `truncate(写前)` 会把**别人成功写下的字节一起吃掉**——不可恢复，比留残行糟得多
 * （残行下次读取会容忍并截断）。
 */
describe('回滚：只在「写前 + 本次已写」等于当前大小时才截', () => {
  it('★ 文件比预期大（有别的写者追加过）⇒ 放弃回滚，不截别人的字节', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'e.jsonl')
    await writeFile(文件, 版本头, 'utf8')
    const 写前 = (await readFile(文件, 'utf8')).length
    // 模拟「我们写了 5 字节 + 别人又追加了一行」
    await writeFile(文件, 版本头 + 'AAAAA' + '{"别人的行":1}\n', 'utf8')
    const { open } = await import('node:fs/promises')
    const handle = await open(文件, 'r+')
    try {
      // 期望当前大小 = 写前 + 5，实际更大 ⇒ 必须返回 false 且不动文件
      const 截了 = await truncateForRollback(文件, 写前, handle, 写前 + 5)
      expect(截了, '对不上就不许截').toBe(false)
      expect(await readFile(文件, 'utf8'), '别人的字节一个都不许少').toContain('{"别人的行":1}')
    } finally {
      await handle.close()
    }
  })

  it('★ 对得上 ⇒ 正常回滚（这条路径不能因为上面那条被废掉）', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'e.jsonl')
    await writeFile(文件, 版本头 + 'AAAAA', 'utf8')
    const { open } = await import('node:fs/promises')
    const handle = await open(文件, 'r+')
    try {
      const 截了 = await truncateForRollback(文件, 版本头.length, handle, 版本头.length + 5)
      expect(截了).toBe(true)
      expect(await readFile(文件, 'utf8')).toBe(版本头)
    } finally {
      await handle.close()
    }
  })
})
