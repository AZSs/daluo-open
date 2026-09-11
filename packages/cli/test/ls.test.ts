import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '@daluo/core'
import { listSessions, printSessions, summarize, truncate } from '../src/ls.ts'

/** daluo ls（spec/b1-cli.md）：会话列表——fold 态摘要 + 单会话损坏容错。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ls-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个会话文件：created + 若干 user/assistant 消息。 */
async function seedSession(
  dir: string,
  name: string,
  sessionId: string,
  turns: { user?: string; assistant?: string }[],
  mtime: number,
): Promise<string> {
  const file = join(dir, name)
  const log = await EventLog.restore(file)
  let seq = 1
  const ts = new Date(mtime).toISOString()
  await log.append({ sessionId, seq: seq++, ts, type: 'session/created' })
  for (const turn of turns) {
    if (turn.user) {
      await log.append({ sessionId, seq: seq++, ts, type: 'message/user', content: turn.user })
    }
    if (turn.assistant) {
      await log.append({
        sessionId, seq: seq++, ts, type: 'message/assistant',
        content: [{ type: 'text', text: turn.assistant }],
      })
    }
  }
  await utimes(file, new Date(mtime), new Date(mtime))
  return file
}

describe('listSessions', () => {
  it('列会话：fold 态末条消息摘要 + 事件数 + 按 lastActive desc', async () => {
    const dir = await tempDir()
    const tOld = Date.now() - 60_000
    await seedSession(dir, 's-old.jsonl', 's-old', [{ user: '改 bug', assistant: '已修复并跑测试' }], tOld)
    await seedSession(dir, 's-new.jsonl', 's-new', [{ user: '读 data.txt' }, { assistant: '内容是 ABC' }], Date.now())

    const metas = await listSessions(dir)
    expect(metas.length).toBe(2)
    // 按 mtime desc：新在前
    expect(metas[0]?.file).toBe('s-new.jsonl')
    expect(metas[1]?.file).toBe('s-old.jsonl')
    // 摘要 = fold 态末条消息（s-new 末条 assistant 文本 / s-old 末条 assistant 文本）
    expect(metas[0]).toMatchObject({ file: 's-new.jsonl', sessionId: 's-new', events: 3, lastMessage: '内容是 ABC' })
    expect(metas[1]).toMatchObject({ file: 's-old.jsonl', sessionId: 's-old', events: 3, lastMessage: '已修复并跑测试' })
    expect(metas[0]!.corrupt).toBeUndefined()
  })

  it('末条是 user 消息（会话没生成完）→ 摘要是 user 原句', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-q.jsonl', 's-q', [{ user: '帮我写个脚本' }], Date.now())
    const [meta] = await listSessions(dir)
    expect(meta).toMatchObject({ file: 's-q.jsonl', lastMessage: '帮我写个脚本', events: 2 })
  })

  it('空目录 → []（无会话）', async () => {
    const dir = await tempDir()
    expect(await listSessions(dir)).toEqual([])
  })

  it('目录不存在 → []（不 throw）', async () => {
    expect(await listSessions(join(await tempDir(), 'nope'))).toEqual([])
  })

  it('损坏单会话标 corrupt，不中断其它会话', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-good.jsonl', 's-good', [{ user: 'hi', assistant: 'yo' }], Date.now())
    await writeFile(join(dir, 's-bad.jsonl'), 'not-json-at-all\n{{{{', 'utf8') // 损坏文件
    await writeFile(join(dir, 'ignored.txt'), 'x', 'utf8') // 非 .jsonl 忽略

    const metas = await listSessions(dir)
    const bad = metas.find((m) => m.file === 's-bad.jsonl')
    expect(bad).toMatchObject({ file: 's-bad.jsonl', corrupt: true })
    expect(metas.find((m) => m.file === 's-good.jsonl')).toMatchObject({ file: 's-good.jsonl', lastMessage: 'yo' })
    expect(metas.length).toBe(2) // 只列 .jsonl
  })
})

describe('summarize / truncate', () => {
  it('assistant 多 text part 拼接', () => {
    expect(summarize({ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })).toBe('ab')
  })
  it('truncate 超长加省略号', () => {
    expect(truncate('1234567890', 5)).toBe('12345…')
    expect(truncate('12345', 5)).toBe('12345')
  })
})

describe('printSessions（打印壳——防糊弄：真输出到 stdout）', () => {
  afterEach(() => vi.restoreAllMocks())

  it('列会话：每行含 file/sessionId/事件数/摘要截断 + corrupt 标注', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-one.jsonl', 's-one', [{ user: 'hi', assistant: 'x'.repeat(90) }], Date.now())
    await writeFile(join(dir, 's-bad.jsonl'), 'nope', 'utf8')
    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    await printSessions(listSessions(dir))
    const out = lines.join('')
    expect(out).toContain('s-one.jsonl')
    expect(out).toContain('s-one')
    expect(out).toContain('…') // 摘要截断
    expect(out).toContain('[corrupt]') // 坏会话标注
  })

  it('无会话 → 提示文案', async () => {
    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    await printSessions(listSessions(join(await tempDir(), 'empty')))
    expect(lines.join('')).toContain('无历史会话')
  })

  it('输出续跑指引，且用最近的非损坏会话（G5：basename 可直接喂 --resume）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-old.jsonl', 's-old', [{ user: '旧' }], Date.now() - 10_000)
    await seedSession(dir, 's-new.jsonl', 's-new', [{ user: '新' }], Date.now())
    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })

    await printSessions(listSessions(dir))
    const out = lines.join('')
    expect(out).toContain('daluo chat --resume s-new.jsonl') // 引导直接可复制
  })

  it('损坏会话不被选为续跑目标', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-ok.jsonl', 's-ok', [{ user: '好' }], Date.now() - 10_000)
    // 更近但损坏
    await writeFile(join(dir, 's-bad.jsonl'), 'nope', 'utf8')
    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })

    await printSessions(listSessions(dir))
    expect(lines.join('')).toContain('--resume s-ok.jsonl') // 跳过 corrupt
  })
})
