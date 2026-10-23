import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import {
  loadEvents, loadEventsDetailed, SessionFormatUnsupportedError, type IgnoredEventInfo,
} from '../../../src/session/storage/jsonl.ts'

/**
 * 「日志比代码新」的方向感知（P0-6，`spec/session-lifecycle.md` 演进）。
 *
 * 此前未知事件类型会落到 `SessionEvent.parse` 失败 → 被包成 **`corrupt session log`**——那是最误导的
 * 诊断（**文件没坏，是比代码新**），使用者会去"修"一份健康的日志。
 * 对齐 dsh `SessionFormatUnsupportedError` + `SessionEvent.ignorable` 信封
 * （`session-persistence/src/storage-contract.ts:66-78`）：不认识的**必需**事件 ⇒ 具名拒绝；
 * 标了 `ignorable` 的 ⇒ 跳过 + 如实报告。
 */

const HEADER = '{"$daluoFormat":1}\n'
const ISO = '2026-09-07T00:00:00.000Z'
const created = (seq = 1): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: ISO, type: 'session/created' }) + '\n'
const user = (seq: number, content = '问题'): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: ISO, type: 'message/user', content }) + '\n'
/** 未来版本的一条事件（本版本不认识）。 */
const future = (seq: number, ignorable?: boolean): string =>
  JSON.stringify({ sessionId: 's1', seq, ts: ISO, type: 'telemetry/heartbeat', beat: 7, ...(ignorable === true ? { ignorable: true } : {}) }) + '\n'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-fwd-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('「日志比代码新」的方向感知（P0-6）', () => {
  it('★ 未知类型且未标 ignorable → **具名方向感知拒绝**（不是 corrupt）', async () => {
    const file = join(await tempDir(), 'newer.jsonl')
    await writeFile(file, HEADER + created() + future(2), 'utf8')

    const err = await loadEvents(file).then(
      () => undefined,
      (e: unknown) => e as Error,
    )
    expect(err).toBeInstanceOf(SessionFormatUnsupportedError) // ★ 具名（与「损坏」分开）
    expect(err?.name).toBe('SessionFormatUnsupportedError')
    // 方向要写清：很可能是更新的 harness 写的 + 该怎么办
    expect(err?.message).toContain('更新的 harness')
    expect(err?.message).toContain('telemetry/heartbeat')
    expect(err?.message).toContain('ignorable')
    expect(err?.message).not.toContain('corrupt') // ★ 别再说"损坏"（那是最误导的诊断）
  })

  it('★ 未知类型 + ignorable:true → 打开成功、不进 fold、且**如实报告**', async () => {
    const file = join(await tempDir(), 'newer-ignorable.jsonl')
    await writeFile(file, HEADER + created() + future(2, true) + user(3, '继续干活'), 'utf8')

    const ignored: IgnoredEventInfo[] = []
    const log = await EventLog.restore(file, { onIgnored: (i) => ignored.push(i) })

    // 打开成功，且**跳过的没进投影**（否则会重构出一个错的会话）
    expect(log.snapshot().map((e) => e.type)).toEqual(['session/created', 'message/user'])
    expect(log.state.messages.map((m) => (m.role === 'user' ? m.content : ''))).toEqual(['继续干活'])
    // **不静默丢**：调用方拿得到「跳过了哪一条、在第几行、它自称 seq 几」
    expect(ignored).toHaveLength(1)
    expect(ignored[0]).toMatchObject({ type: 'telemetry/heartbeat', line: 3, seq: 2 })
  })

  /**
   * ★ **不给回调也不许静默丢**（`G1-04` 自审 L5）。
   *
   * 旧契约是「`onIgnored` 不给就等于静默丢，本仓不允许」—— 靠**注释**要求调用方记得传，
   * 而全仓 20+ 个 `EventLog.restore` 调用点**一个都没传**（`usage` / `server` / `ls` 都只传 `onTruncated`）。
   * 于是「日志比代码新」这件事在任何读侧都不可见：断裂归因整条消失，而 usage 上看起来只是「没断过」。
   * 现在跳过的事实**默认收在实例上**（`log.ignored`），回调只是「想立刻处理」的附加通道。
   */
  it('★ 不传 `onIgnored` ⇒ 跳过的事实仍在 `log.ignored` 上（不许依赖调用方记得传）', async () => {
    const file = join(await tempDir(), 'newer-no-callback.jsonl')
    await writeFile(file, HEADER + created() + future(2, true) + user(3, '继续干活'), 'utf8')

    const log = await EventLog.restore(file) // 注意：一个回调都不给

    expect(log.ignored).toHaveLength(1)
    expect(log.ignored[0]).toMatchObject({ type: 'telemetry/heartbeat', line: 3, seq: 2 })
    // 正控：干净日志上它是空数组（不是「永远有一条」的恒真判据）
    const clean = join(await tempDir(), 'clean.jsonl')
    await writeFile(clean, HEADER + created() + user(2), 'utf8')
    expect((await EventLog.restore(clean)).ignored).toEqual([])
  })

  it('★ seq 空档不撞号：跳过 ignorable 后 nextSeq 用「见过的最大 seq」，后续 append 与再读都正常', async () => {
    const file = join(await tempDir(), 'gap.jsonl')
    await writeFile(file, HEADER + created() + future(2, true) + user(3, '问'), 'utf8')

    const log = await EventLog.restore(file)
    // 数组长度是 2，但**见到过**的最大 seq 是 3 ⇒ 下一个必须是 4（按长度推会撞出重复 seq）
    expect(log.nextSeq()).toBe(4)

    await log.append({
      sessionId: 's1', seq: log.nextSeq(), ts: ISO, type: 'message/assistant',
      content: [{ type: 'text', text: '答' }],
    })

    // 再读一次：seq 必须仍然单调（撞号的话这里会报「seq 非单调」——会话「能读不能续写」）
    const again = await EventLog.restore(file)
    expect(again.snapshot().map((e) => e.seq)).toEqual([1, 3, 4])
    // 连跳过的那条也算进「见过的」：被跳过的是 seq 2，文件里最高是 4 ⇒ 下一个 5
    expect(again.nextSeq()).toBe(5)
  })

  it('诊断收窄：type **缺失/非字符串** → 仍是 corrupt（不是「更新的 harness」）', async () => {
    const file = join(await tempDir(), 'dirty.jsonl')
    await writeFile(file, HEADER + created() + '{"sessionId":"s1","foo":"bar"}\n', 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)

    const file2 = join(await tempDir(), 'dirty2.jsonl')
    await writeFile(file2, HEADER + created() + JSON.stringify({ sessionId: 's1', seq: 2, ts: ISO, type: 42 }) + '\n', 'utf8')
    await expect(loadEvents(file2)).rejects.toThrow(/corrupt session log/)
  })

  it('版本头优先级：headerVersion 超前 → 整份拒读（方向感知），逐事件判据到不了', async () => {
    const file = join(await tempDir(), 'v9.jsonl')
    await writeFile(file, '{"$daluoFormat":9}\n' + created() + future(2, true), 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/需升级/)
  })

  it('零迁移：既有事件（无 ignorable）照读；ignorable 是可选字段', async () => {
    const file = join(await tempDir(), 'old.jsonl')
    await writeFile(file, HEADER + created() + user(2, '老日志'), 'utf8')
    const { events, lastSeenSeq } = await loadEventsDetailed(file)
    expect(events).toHaveLength(2)
    expect(lastSeenSeq).toBe(2)
    // 顺带钉住：读旧文件不产生任何额外写入（只读语义不变）
    expect(await readFile(file, 'utf8')).toContain('"老日志"')
  })

  it('多条未知 ignorable 连续跳过：全部报告 + lastSeenSeq 取最大值', async () => {
    const file = join(await tempDir(), 'multi.jsonl')
    await writeFile(file, HEADER + created() + future(2, true) + future(3, true) + user(4, 'x'), 'utf8')
    const ignored: IgnoredEventInfo[] = []
    const { events, lastSeenSeq } = await loadEventsDetailed(file, { onIgnored: (i) => ignored.push(i) })
    expect(events.map((e) => e.seq)).toEqual([1, 4])
    expect(ignored.map((i) => i.seq)).toEqual([2, 3])
    expect(lastSeenSeq).toBe(4)
  })
})
