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
