import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { appendEventLine, loadEventLinesRepairing } from '@daluo/core/internal'
import { MemoryEvent, MemoryLog, USER_ORIGIN } from '../src/memory.ts'

/**
 * GitHub #144 的确定性现场：`restore()` 完成日志读取之后、记录 `已知字节` 之前，
 * 另一个进程恰好追加了一条事件。旧实现会把「读期间新增的字节」算进已知水位，导致下一次
 * `追平盘上()` 误判已同步，按旧末条算 seq ⇒ 撞号。
 */
const 钩子 = vi.hoisted(() => ({ 读后: undefined as undefined | (() => Promise<void>) }))
vi.mock('@daluo/core/internal', async (importOriginal) => {
  const 实际 = await importOriginal<typeof import('@daluo/core/internal')>()
  return {
    ...实际,
    loadEventLinesRepairing: async (...参数: Parameters<typeof 实际.loadEventLinesRepairing>) => {
      const 结果 = await 实际.loadEventLinesRepairing(...参数)
      const 读后 = 钩子.读后
      钩子.读后 = undefined
      if (读后 !== undefined) await 读后()
      return 结果
    },
  }
})

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('restore 读后水位竞态（GitHub #144）', () => {
  it('★ 读期间另一写者追加：下一次 remember 必须追平后再取 seq，不许撞号', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-restore-race-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const 首 = await MemoryLog.restore(file)
    await 首.remember({ key: 'a', content: '第一条', origin: USER_ORIGIN })

    钩子.读后 = async () => {
      await appendEventLine(file, JSON.stringify({
        seq: 2,
        ts: new Date().toISOString(),
        type: 'memory/write',
        key: 'b',
        content: '读期间追加',
        origin: USER_ORIGIN,
      }) + '\n')
    }
    const 竞态实例 = await MemoryLog.restore(file)
    await 竞态实例.remember({ key: 'c', content: '第三条', origin: USER_ORIGIN })

    const 最终 = await MemoryLog.restore(file)
    expect(最终.snapshot().map((e) => e.seq)).toEqual([1, 2, 3])
    expect(new Set(最终.snapshot().map((e) => e.seq)).size).toBe(3)
  })

  it('★ refresh 追平读期间追加：写前水位不能把未读入的字节算成已同步', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-refresh-race-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const 首 = await MemoryLog.restore(file)
    await 首.remember({ key: 'a', content: '第一条', origin: USER_ORIGIN })
    const 实例 = await MemoryLog.restore(file)
    // 先让磁盘比本实例水位多一行，确保 refresh 真的进入重放分支
    await appendEventLine(file, JSON.stringify({
      seq: 2,
      ts: new Date().toISOString(),
      type: 'memory/write',
      key: 'b',
      content: '重放前已在盘上',
      origin: USER_ORIGIN,
    }) + '\n')

    钩子.读后 = async () => {
      await appendEventLine(file, JSON.stringify({
        seq: 3,
        ts: new Date().toISOString(),
        type: 'memory/write',
        key: 'c',
        content: 'refresh 读期间追加',
        origin: USER_ORIGIN,
      }) + '\n')
    }
    await 实例.refresh()
    await 实例.remember({ key: 'd', content: '第四条', origin: USER_ORIGIN })

    const 最终 = await MemoryLog.restore(file)
    expect(最终.snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  it('★ 残行修复后的水位不能回到读前大小：随后等长追加不得撞 seq', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-torn-watermark-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const 首 = await MemoryLog.restore(file)
    await 首.remember({ key: 'a', content: '第一条', origin: USER_ORIGIN })
    await 首.remember({ key: 'b', content: '第二条', origin: USER_ORIGIN })
    const 有效前缀 = await readFile(file, 'utf8')
    const 后续事件 = JSON.stringify({
      seq: 3,
      ts: new Date().toISOString(),
      type: 'memory/write',
      key: 'c',
      content: '等长追加',
      origin: USER_ORIGIN,
    }) + '\n'
    // 残行与后续合法行等长：修复截掉后，再追加同样的字节数，文件大小恰好回到读前值。
    await writeFile(file, 有效前缀 + '!'.repeat(Buffer.byteLength(后续事件, 'utf8')), 'utf8')

    const 竞态实例 = await MemoryLog.restore(file)
    await appendEventLine(file, 后续事件)
    await 竞态实例.remember({ key: 'd', content: '第四条', origin: USER_ORIGIN })

    const 最终 = await MemoryLog.restore(file)
    expect(最终.snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  it('★ BOM + 残行时快照字节要含 BOM，且等于修复后的真实文件大小', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-bom-watermark-'))
    dirs.push(dir)
    const file = join(dir, 'memory.jsonl')
    const 首 = await MemoryLog.restore(file)
    await 首.remember({ key: 'a', content: '第一条', origin: USER_ORIGIN })
    const 有效 = await readFile(file, 'utf8')
    await writeFile(file, '\uFEFF' + 有效 + '{"seq":2', 'utf8')
    let 快照 = -1
    await loadEventLinesRepairing(file, (raw) => MemoryEvent.parse(raw), { label: 'memory', onSnapshot: (n) => { 快照 = n } })
    expect(快照).toBe((await stat(file)).size)
  })
})
