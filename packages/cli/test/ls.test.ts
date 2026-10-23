import { appendFile, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, repairLedgerPathOf } from '@daluo/core'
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

/** 造一个会话文件：created + 若干 user/assistant 消息（可选：改名 / 归档）。 */
async function seedSession(
  dir: string,
  name: string,
  sessionId: string,
  turns: { user?: string; assistant?: string }[],
  mtime: number,
  opts: { title?: string; archived?: boolean } = {},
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
  if (opts.title !== undefined) {
    await log.append({ sessionId, seq: seq++, ts, type: 'session/renamed', title: opts.title })
  }
  if (opts.archived !== undefined) {
    await log.append({ sessionId, seq: seq++, ts, type: 'session/archived', archived: opts.archived })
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

describe('listSessions 的派生索引（G3-45，spec/derived-index.md）', () => {
  /** 直接开索引库改一行（判据要证明「真的用了缓存」，不是靠猜）。 */
  async function 改索引里的标题(indexFile: string, file: string, title: string): Promise<void> {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(indexFile)
    const row = db.prepare('SELECT payload FROM session_meta WHERE file = ?').get(file) as { payload: string }
    const payload = JSON.parse(row.payload) as Record<string, unknown>
    payload.title = title
    db.prepare('UPDATE session_meta SET payload = ? WHERE file = ?').run(JSON.stringify(payload), file)
    db.close()
  }

  it('★ 索引与「逐份 fold」结果一致（索引只是加速，不改语义）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 'a.jsonl', 's-a', [{ user: '第一问', assistant: '第一答' }], Date.now() - 1000)
    await seedSession(dir, 'b.jsonl', 's-b', [{ user: '第二问', assistant: '第二答' }], Date.now())
    const 直读 = await listSessions(dir)
    const 走索引 = await listSessions(dir, { indexFile: join(dir, 'index', 'session.sqlite') })
    expect(走索引).toEqual(直读)
  })

  it('★ 文件没变 ⇒ 用缓存（改索引里的标题，列表就读到它）；文件一变（size/mtime）⇒ 重新 fold', async () => {
    const dir = await tempDir()
    const indexFile = join(dir, 'index', 'session.sqlite')
    const mtime = Date.now() - 5000
    const path = await seedSession(dir, 'a.jsonl', 's-a', [{ user: '问', assistant: '答' }], mtime)
    await listSessions(dir, { indexFile }) // 首次：fold + 写回
    await 改索引里的标题(indexFile, 'a.jsonl', '缓存标记')
    // (size, mtime) 都没动 ⇒ 必须命中缓存
    expect((await listSessions(dir, { indexFile }))[0]?.title).toBe('缓存标记')
    // 会话真的长了一条（size 与 mtime 都变）⇒ 必须重新 fold（缓存标记消失，回到真标题）
    const log = await EventLog.restore(path)
    await log.append({
      sessionId: 's-a', seq: (log.state.messages.length + 2), ts: new Date(mtime + 1000).toISOString(),
      type: 'message/user', content: '又追加了一句',
    })
    await utimes(path, new Date(mtime + 1000), new Date(mtime + 1000))
    const 后 = (await listSessions(dir, { indexFile }))[0]!
    expect(后.title).not.toBe('缓存标记')
    expect(后.lastMessage, '重新 fold ⇒ 看到追加的那一句').toBe('又追加了一句')
  })

  it('★ 索引库损坏 ⇒ 回落逐份 fold（结果照旧正确，不静默给半个列表）', async () => {
    const dir = await tempDir()
    const indexFile = join(dir, 'index', 'session.sqlite')
    await seedSession(dir, 'a.jsonl', 's-a', [{ user: '问', assistant: '答' }], Date.now())
    await listSessions(dir, { indexFile })
    await writeFile(indexFile, 'not-a-sqlite-db', 'utf8') // 弄坏
    const metas = await listSessions(dir, { indexFile })
    expect(metas[0]).toMatchObject({ file: 'a.jsonl', sessionId: 's-a', lastMessage: '答' })
  })

  it('★ 损坏会话**不进缓存**（每次都如实标 corrupt，不会因为缓存把坏的说成好的）', async () => {
    const dir = await tempDir()
    const indexFile = join(dir, 'index', 'session.sqlite')
    await seedSession(dir, 'good.jsonl', 's-g', [{ user: 'hi', assistant: 'yo' }], Date.now())
    await writeFile(join(dir, 'bad.jsonl'), 'not-json\n{{{{', 'utf8')
    for (let i = 0; i < 2; i += 1) {
      const metas = await listSessions(dir, { indexFile })
      expect(metas.find((m) => m.file === 'bad.jsonl')).toMatchObject({ corrupt: true })
      expect(metas.find((m) => m.file === 'good.jsonl')).toMatchObject({ lastMessage: 'yo' })
    }
  })
})

describe('listSessions 归档语义（spec/session-lifecycle.md 决策 4）', () => {
  it('返回值带 title / archived（fold 态投影）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-t.jsonl', 's-t', [{ user: 'hi' }], Date.now(), { title: '重要会话' })
    await seedSession(dir, 's-a.jsonl', 's-a', [{ user: 'hi' }], Date.now(), { archived: true })
    await seedSession(dir, 's-p.jsonl', 's-p', [{ user: 'hi' }], Date.now()) // 普通会话

    const all = await listSessions(dir, { includeArchived: true })
    expect(all.find((m) => m.file === 's-t.jsonl')).toMatchObject({ title: '重要会话', archived: false })
    expect(all.find((m) => m.file === 's-a.jsonl')).toMatchObject({ archived: true })
    expect(all.find((m) => m.file === 's-p.jsonl')?.archived).toBe(false)
  })

  it('缺省排除 archived（旧会话不再永远混在列表里）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-live.jsonl', 's-live', [{ user: '活着' }], Date.now())
    await seedSession(dir, 's-old.jsonl', 's-old', [{ user: '归档了' }], Date.now(), { archived: true })

    const metas = await listSessions(dir)
    expect(metas.map((m) => m.file)).toEqual(['s-live.jsonl'])

    // includeArchived = 显式取回视图（`daluo ls --archived`）
    const withArchived = await listSessions(dir, { includeArchived: true })
    expect(withArchived.map((m) => m.file).sort()).toEqual(['s-live.jsonl', 's-old.jsonl'])
  })

  it('corrupt 会话拿不到投影 → 维持现状列出（不因新增字段改变容错行为）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 's-bad.jsonl'), 'nope', 'utf8')
    const metas = await listSessions(dir)
    expect(metas.find((m) => m.file === 's-bad.jsonl')?.corrupt).toBe(true) // 仍可见、仍标注
  })

  it('printSessions 有 title 优先显示（title 进输出行）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-named.jsonl', 's-named', [{ user: 'hi' }], Date.now(), { title: '调试登录' })
    await seedSession(dir, 's-plain.jsonl', 's-plain', [{ user: 'hi' }], Date.now())
    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    try {
      await printSessions(listSessions(dir))
    } finally {
      vi.restoreAllMocks()
    }
    const out = lines.join('')
    expect(out).toContain('调试登录') // 有 title 显示 title
    expect(out).toContain('s-named.jsonl') // 文件名仍在（--resume 要用）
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

describe('只读纪律：列目录不改会话文件（spec/session-replay.md 决策 3）', () => {
  it('★ 对末行残行的会话跑 listSessions：文件字节不变、无修复账（修前必红）', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-torn.jsonl', 's-torn', [{ user: 'hi', assistant: 'yo' }], Date.now())
    // 末行物理写一半（崩溃/断电形态）——只读命令不许截断它、也不许写修复账
    await appendFile(file, '{"sessionId":"s-torn","seq":4,"ts":"2026-10-10T00:00:0')
    const torn = await readFile(file, 'utf8')

    const metas = await listSessions(dir)
    // 残行只被忽略：会话仍**正常**列出（torn tail 属可恢复，不算 corrupt）
    expect(metas.find((m) => m.file === 's-torn.jsonl')).toMatchObject({ events: 3, lastMessage: 'yo' })
    // ① 文件一个字节没动；② 没有旁路的修复账
    expect(await readFile(file, 'utf8')).toBe(torn)
    await expect(stat(repairLedgerPathOf(file))).rejects.toThrow()
  })
})

describe('损坏可见性：末行残行必须让使用者知道（G3-38 / spec/corruption-policy.md 决策 3）', () => {
  it('★ 末行残行 ⇒ 该行标 truncated（不是 corrupt——残行可恢复）', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-torn.jsonl', 's-torn', [{ user: 'hi', assistant: 'yo' }], Date.now())
    await appendFile(file, '{"sessionId":"s-torn","seq":4,"ts":"2026-10-10T00:00:0')

    const [meta] = await listSessions(dir)
    expect(meta).toMatchObject({ file: 's-torn.jsonl', events: 3, truncated: true })
    expect(meta?.corrupt).toBeUndefined() // 残行 ≠ 损坏：仍列出、仍可续跑
  })

  it('★ printSessions 把残行印成 [torn-tail]（与 [corrupt] 并列的第二个出口）', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-torn.jsonl', 's-torn', [{ user: 'hi' }], Date.now())
    await appendFile(file, '{"sessionId":"s-torn","seq":3,"ts":"2026-10-10T00:00:0')

    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    try {
      await printSessions(listSessions(dir))
    } finally {
      vi.restoreAllMocks()
    }
    expect(lines.join('')).toContain('[torn-tail]')
  })

  /**
   * `G1-04` 自审 L5：`ignorable` 未知事件被跳过是**正确**的，但列表此前只报 `[torn-tail]`/`[corrupt]`，
   * 「日志比代码新」在 `daluo ls` 上完全不可见（事件数静默少算）。
   */
  it('★ 跳过的 ignorable 未知事件 ⇒ 列表标 [ignored N: 类型]', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-newer.jsonl', 's-newer', [{ user: 'hi' }], Date.now())
    await appendFile(file, '{"sessionId":"s-newer","seq":99,"ts":"2026-10-10T00:00:00.000Z","type":"telemetry/heartbeat","beat":7,"ignorable":true}\n')

    const [meta] = await listSessions(dir)
    expect(meta?.corrupt).toBeUndefined() // 跳过 ≠ 损坏
    expect(meta?.ignored).toHaveLength(1)
    expect(meta?.ignored?.[0]).toMatchObject({ type: 'telemetry/heartbeat', seq: 99 })

    const lines: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true })
    try {
      await printSessions(listSessions(dir))
    } finally {
      vi.restoreAllMocks()
    }
    expect(lines.join('')).toContain('[ignored 1: telemetry/heartbeat]')
  })

  it('干净会话 ⇒ 列表不带 [ignored（标记不许常驻）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-clean.jsonl', 's-clean', [{ user: 'hi' }], Date.now())
    const [meta] = await listSessions(dir)
    expect(meta?.ignored).toBeUndefined()
  })

  it('干净会话 ⇒ 不带 truncated（不误报）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-ok.jsonl', 's-ok', [{ user: 'hi' }], Date.now())
    expect((await listSessions(dir))[0]?.truncated).toBeUndefined()
  })
})
