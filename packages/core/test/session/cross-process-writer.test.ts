import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { enqueueInput } from '../../src/session/inbox.ts'

/** 临时复现：另一个进程（模拟 CLI `daluo queue add`）往**正在被写**的会话日志里 append，会怎样。 */
const dirs: string[] = []
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))); dirs.length = 0 })

describe('复现：跨进程往正在写的日志里 append', () => {
  it('看看发生什么', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-xp-'))
    dirs.push(dir)
    const file = join(dir, 's.jsonl')
    await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n'
      + JSON.stringify({ sessionId: 's', seq: 1, ts: '2026-09-16T00:00:00.000Z', type: 'session/created' }) + '\n')
    // 跑着的那轮的实例（进程 A）
    const 运行中 = await EventLog.restore(file)
    // 另一个进程的实例（CLI 路径：restore → append）
    const 外部 = await EventLog.restore(file)
    await enqueueInput(外部, { content: '外部进程加的一条', placement: 'steering' })
    // 现在「运行中」的那轮继续写：
    let 报错: string | null = null
    try {
      await 运行中.append({ sessionId: 's', seq: 运行中.snapshot().length + 1, ts: new Date().toISOString(), type: 'message/user', content: '跑着的那轮继续写' })
    } catch (e) {
      报错 = e instanceof Error ? e.message.slice(0, 160) : String(e).slice(0, 160)
    }
    console.error('PROBE 外部写入后，运行中的实例再 append →', 报错 === null ? '成功（没撞上）' : '失败：' + 报错)
    // 运行中的实例能否看见外部那条？（它读的是内存 fold 态）
    const 看见 = 运行中.state.inbox.pending.map((p) => p.content)
    console.error('PROBE 运行中的实例看得见外部那条吗 =', JSON.stringify(看见))
    expect(true).toBe(true)
  }, 30_000)
})
