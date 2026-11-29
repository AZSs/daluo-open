import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadEvents, repairTornTail } from '../../../src/session/storage/jsonl.ts'

/**
 * torn tail 容忍（spec/agent-complete.md G3 + spec/jsonl-store.md 演进）：
 * 进程被强杀/断电会留下写一半的末行，原实现一律 throw → `--resume` 失败、**整个会话弃档**。
 *
 * 关键边界：只容忍**物理写一半**（JSON 解析失败），且**仅限最后一个有内容的行**。
 * - 中间行损坏 → 仍 fail loud（真相不可静默损坏）
 * - 末行是**合法 JSON 但 schema 非法** → 仍 throw（那是逻辑脏数据，不是崩溃残行）
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-torn-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const HEADER = '{"$daluoFormat":1}\n'
function created(seq = 1): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: '2026-09-10T01:00:00.000Z', type: 'session/created' }) + '\n'
}
function userMsg(seq: number, content: string): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: '2026-09-10T02:00:00.000Z', type: 'message/user', content }) + '\n'
}

describe('torn tail 容忍（崩溃可恢复）', () => {
  it('末行 JSON 写一半 → 容忍，返回前面的事件（不丢整个会话）', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    // 模拟：created + user 完整落盘，第三行写到一半被杀
    await writeFile(file, HEADER + created() + userMsg(2, '你好') + '{"sessionId":"s1","seq":3,"ts":"2026-09', 'utf8')

    const events = await loadEvents(file)
    expect(events).toHaveLength(2) // 前面两条完整事件仍可读
    expect(events[1]!.type).toBe('message/user')
  })

  it('末行损坏 → onTruncated 回调告知（不静默吞，用户能看到截断）', async () => {
    const file = join(await tempDir(), 'torn.jsonl')
    await writeFile(file, HEADER + created() + '{"broken":', 'utf8')

    const onTruncated = vi.fn()
    await loadEvents(file, { onTruncated })
    expect(onTruncated).toHaveBeenCalledTimes(1)
    expect(onTruncated.mock.calls[0]![0]).toMatchObject({ line: 3 }) // 行号（含头行）
  })

  it('末行损坏且无结尾换行（典型 torn tail）→ 同样容忍', async () => {
    const file = join(await tempDir(), 'torn2.jsonl')
    await writeFile(file, HEADER + created() + '{"sessionId":"s1","seq":2', 'utf8') // 无 \n 结尾
    expect(await loadEvents(file)).toHaveLength(1)
  })

  it('中间行损坏 → 仍 fail loud（不误伤真损坏的暴露）', async () => {
    const file = join(await tempDir(), 'mid.jsonl')
    await writeFile(file, HEADER + created() + '{"broken":\n' + userMsg(3, '后续'), 'utf8')

    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('末行是合法 JSON 但 schema 非法 → 仍 throw（逻辑脏数据 ≠ 崩溃残行）', async () => {
    const file = join(await tempDir(), 'dirty.jsonl')
    // JSON 可解析（不是写一半），但缺 seq/type —— 这是真损坏，必须暴露
    await writeFile(file, HEADER + created() + '{"sessionId":"s1","foo":"bar"}\n', 'utf8')

    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('关闭容忍（tolerateTornTail: false）→ 回到 fail loud（显式可选）', async () => {
    const file = join(await tempDir(), 'torn3.jsonl')
    await writeFile(file, HEADER + created() + '{"broken":', 'utf8')

    await expect(loadEvents(file, { tolerateTornTail: false })).rejects.toThrow(/corrupt session log/)
  })

  it('只有头行 + 残缺行（无任何完整事件）→ throw（与整体非 JSON 同类，属真损坏）', async () => {
    const file = join(await tempDir(), 'first.jsonl')
    await writeFile(file, HEADER + '{"sessionId":"s1","seq":1,"ty', 'utf8')
    // 无「完整的既有事件」作锚 → 无法判定是崩溃残行还是文件本身损坏 → fail loud
    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('整个文件非 JSON（not-json）→ throw（真损坏，不误判为崩溃残行）', async () => {
    const file = join(await tempDir(), 'garbage.jsonl')
    await writeFile(file, 'not-json\n', 'utf8')
    await expect(loadEvents(file)).rejects.toThrow(/corrupt session log/)
  })

  it('文件完整无损坏 → 全部事件，onTruncated 不触发（不误报）', async () => {
    const file = join(await tempDir(), 'clean.jsonl')
    await writeFile(file, HEADER + created() + userMsg(2, 'a') + userMsg(3, 'b') + '\n', 'utf8')
    const onTruncated = vi.fn()
    expect(await loadEvents(file, { onTruncated })).toHaveLength(3)
    expect(onTruncated).not.toHaveBeenCalled()
  })

  it('末尾多个空行不误判为损坏', async () => {
    const file = join(await tempDir(), 'blank.jsonl')
    await writeFile(file, HEADER + created() + '\n\n\n', 'utf8')
    expect(await loadEvents(file)).toHaveLength(1)
  })
})

describe('崩溃恢复完整链路（G3 端到端）', () => {
  it('残行 → restore 修复 → 续写 → 再次 restore 成功（会话真能续跑）', async () => {
    const { EventLog } = await import('../../../src/session/event-log.ts')
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    // 模拟断电：created + user 完整落盘，第三个事件写到一半被杀（无结尾换行）
    await writeFile(file, HEADER + created() + userMsg(2, '第一问') + '{"sessionId":"s1","seq":3,"ts":"2026-09-10T03:00:0', 'utf8')

    const lines: number[] = []
    const log = await EventLog.restore(file, { onTruncated: (i) => lines.push(i.line) })
    expect(log.snapshot()).toHaveLength(2) // 前面的事件都在，会话没弃档
    expect(lines).toEqual([4])

    // 续写（关键：若残行未物理截掉，新事件会与残行拼成一行写坏）
    await log.append({ sessionId: 's1', seq: 3, ts: '2026-09-10T04:00:00.000Z', type: 'message/user', content: '第二问' })

    // 再次 restore（模拟下次启动）：应无截断、事件齐全——残行已被修复，不会变「中间损坏」
    const again = await EventLog.restore(file, { onTruncated: () => { throw new Error('不应再次截断') } })
    expect(again.snapshot()).toHaveLength(3)
    expect(again.snapshot()[2]!.type).toBe('message/user')
  })

  it('残行被物理截掉（不再留在文件里污染后续）', async () => {
    const { EventLog } = await import('../../../src/session/event-log.ts')
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await writeFile(file, HEADER + created() + '{"broken":', 'utf8')

    await EventLog.restore(file)
    const content = await (await import('node:fs/promises')).readFile(file, 'utf8')
    expect(content).not.toContain('{"broken":') // 残行已清除
    expect(content.endsWith('\n')).toBe(true) // 以换行结尾
  })
})

describe('repairTornTail 的 stale 行号（P1：不凭读时快照删当前文件）', () => {
  it('★ 行号指向的那一行现在已是**合法事件** ⇒ 整份文件逐字节不变（不许 fallback 删掉它）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    // 读者当时看到的是第 2 行残行；别的进程已把它修好并在同一行号上写了一条完整事件（无尾换行）
    const 完整 = HEADER + '{"seq":1,"type":"x"}\n' + '{"seq":2,"type":"y"}'
    await writeFile(file, 完整, 'utf8')
    await repairTornTail(file, 3) // 读者当时记下的「第 3 行是残行」
    expect(await readFile(file, 'utf8')).toBe(完整)
  })

  it('行号确实指向残行 ⇒ 仍按行号截断（issue #33 的「残行带结尾换行」不回归）', async () => {
    const file = join(await tempDir(), 's.jsonl')
    await writeFile(file, HEADER + '{"seq":1,"type":"x"}\n' + '{"seq":2,"ty\n', 'utf8')
    await repairTornTail(file, 3) // 第 1 行版本头、第 2 行完整事件、第 3 行残行
    expect(await readFile(file, 'utf8')).toBe(HEADER + '{"seq":1,"type":"x"}\n')
  })
})
