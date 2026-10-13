import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'

import { EXIT } from '../src/exit-codes.ts'
import { runLogCommand } from '../src/log.ts'

/**
 * `daluo log --export`（`spec/session-export.md` 演进节，`G8-26`）：会话日志导出的 **CLI 薄壳**。
 *
 * HTTP 侧 `GET /sessions/export` 早已落地（`server.ts`），该 spec 把「CLI 子命令」列为 Out of Scope
 * 的下一笔；本片补上，且**沿用同一条判据**：导出是**字节搬运**，不是「读进来再序列化」——
 * 后者会丢首行格式头 / 字段序 / 转义形式（判据 1 用 `Buffer.equals` 钉住，丢格式头当场红）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-log-export-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Captured {
  /** 人类可读行（表头 / 尾行渲染）——导出档下必须为空。 */
  out: string[]
  err: string[]
  /** `--export` 的原样字节（可能分多块）。 */
  bytes: Buffer[]
  code: number
}

async function run(argv: string[], cwd: string): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  const bytes: Buffer[] = []
  const code = await runLogCommand(['log', ...argv], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    outBytes: (b) => bytes.push(Buffer.from(b)),
    cwd,
  })
  return { out, err, bytes, code }
}

/** 真 `EventLog` 写一个会话（首行格式头 + 行级 `$sha256` 都是它产出的，不手写日志）。 */
async function seedSession(dir: string, name: string, sessionId: string, turns: string[]): Promise<string> {
  const file = join(dir, '.daluo', 'sessions', name)
  const log = await EventLog.restore(file)
  let seq = 1
  const ts = '2026-10-13T00:00:00.000Z'
  await log.append({ sessionId, seq: seq++, ts, type: 'session/created' })
  for (const turn of turns) {
    await log.append(
      turn.startsWith('u:')
        ? { sessionId, seq: seq++, ts, type: 'message/user', content: turn.slice(2) }
        : { sessionId, seq: seq++, ts, type: 'message/assistant', content: [{ type: 'text', text: turn.slice(2) }] },
    )
  }
  return file
}

describe('daluo log --export', () => {
  it('★ 与磁盘上的 JSONL **逐字节一致**（含首行格式头 + 行级校验和），且 stdout 上没有别的行', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-1.jsonl', 's-1', ['u:你好', 'a:收到'])
    const 原字节 = await readFile(file)

    // 走**会话名**（basename）解析——这就是「比 cat 多出来的那道路径门」
    const r = await run(['--export', 's-1.jsonl'], dir)
    expect(r.code).toBe(EXIT.ok)
    const 导出 = Buffer.concat(r.bytes)
    expect(导出.equals(原字节), '导出若是「读进来再序列化」会丢格式头 / 字段序，这条会当场红').toBe(true)
    expect(r.out, '导出档 stdout 只应有字节：表头 / 尾行渲染一条都不许混进来').toEqual([])
    expect(await readFile(file), '导出是纯读：源文件一个字节都不许动').toEqual(原字节)
  })

  it('★ 导出的字节能**原样回灌**（restore 后事件序列与原文件一致）', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 's-2.jsonl', 's-2', ['u:一', 'a:二', 'u:三'])
    const r = await run(['--export', file], dir)
    expect(r.code).toBe(EXIT.ok)

    const 副本 = join(dir, 'copy.jsonl')
    await writeFile(副本, Buffer.concat(r.bytes))
    const 原 = (await EventLog.restore(file)).snapshot().map((e) => `${e.seq}:${e.type}`)
    const 新 = (await EventLog.restore(副本)).snapshot().map((e) => `${e.seq}:${e.type}`)
    expect(新, '导出必须是可用真相，不是一段装饰性文本').toEqual(原)
  })

  it('--export 缺省取**最近会话**；无会话 ⇒ 退出码 42 且 stdout **一个字节都没有**', async () => {
    const 有会话 = await tempDir()
    const 最新 = await seedSession(有会话, 'new.jsonl', 'new', ['u:hi'])
    await seedSession(有会话, 'old.jsonl', 'old', ['u:old'])
    const { utimes } = await import('node:fs/promises')
    await utimes(join(有会话, '.daluo', 'sessions', 'old.jsonl'), new Date(1_000_000), new Date(1_000_000))

    const 取最新 = await run(['--export'], 有会话)
    expect(取最新.code).toBe(EXIT.ok)
    expect(Buffer.concat(取最新.bytes).equals(await readFile(最新))).toBe(true)

    const 空 = await run(['--export'], await tempDir())
    expect(空.code).toBe(EXIT.input)
    expect(空.bytes, '没得导出时不许把提示混进导出流').toHaveLength(0)
    expect(空.err.join('\n')).toContain('无历史会话')
  })

  it('--export 与 --lines / --repairs 互斥（静默取其一 = 脚本拿到不是它要的那段）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-3.jsonl', 's-3', ['u:hi'])
    for (const argv of [['--export', '--lines', '5', 's-3.jsonl'], ['--export', '--repairs', 's-3.jsonl']]) {
      const r = await run(argv, dir)
      expect(r.code).toBe(EXIT.input)
      expect(r.err.join('\n')).toContain('互斥')
      expect(r.bytes).toHaveLength(0)
    }
  })

  it('--export 指定不存在的会话 ⇒ 退出码 42 + stderr，stdout 无字节', async () => {
    const dir = await tempDir()
    const r = await run(['--export', '没有这个.jsonl'], dir)
    expect(r.code).toBe(EXIT.input)
    expect(r.bytes).toHaveLength(0)
    expect(r.err.join('\n')).toContain('不存在')
  })
})
