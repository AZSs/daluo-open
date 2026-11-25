import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'

import { DEFAULT_LOG_LINES, runLogCommand, 载荷摘要 } from '../src/log.ts'

/**
 * `daluo log`（`spec/session-log-inspect.md`，`G3-10`）：会话日志尾部检视的真消费方。
 *
 * 判据钉在「真日志（真 `EventLog` 写出来的行）→ 真命令 → 真输出/退出码」上，
 * 不手写日志内容（那会绕过本片要验的那条读法）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-log-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Captured {
  out: string[]
  err: string[]
  code: number
}

async function run(argv: string[], cwd: string): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  const code = await runLogCommand(['log', ...argv], { out: (l) => out.push(l), err: (l) => err.push(l), cwd })
  return { out, err, code }
}

/** 事件行（`#<seq> …`）——用来数「打了几条」，不被表头/提示行干扰。 */
function 事件行(lines: readonly string[]): string[] {
  return lines.filter((l) => l.startsWith('#'))
}

/** 造一个会话（真 `EventLog` 写；`turns` 里 `u:`/`a:` 前缀区分 user/assistant）。 */
async function seedSession(
  dir: string,
  name: string,
  sessionId: string,
  turns: string[],
  mtime: number,
): Promise<string> {
  const file = join(dir, '.daluo', 'sessions', name)
  const log = await EventLog.restore(file)
  let seq = 1
  const ts = new Date(mtime).toISOString()
  await log.append({ sessionId, seq: seq++, ts, type: 'session/created' })
  for (const turn of turns) {
    await log.append(
      turn.startsWith('u:')
        ? { sessionId, seq: seq++, ts, type: 'message/user', content: turn.slice(2) }
        : { sessionId, seq: seq++, ts, type: 'message/assistant', content: [{ type: 'text', text: turn.slice(2) }] },
    )
  }
  await utimes(file, new Date(mtime), new Date(mtime))
  return file
}

describe('runLogCommand', () => {
  it('★ `--lines N` 只打印最后 N 条（带 seq 与 type），前面那些一条都不出现', async () => {
    const dir = await tempDir()
    // created(1) + 一(2) 二(3) 三(4) 四(5)
    await seedSession(dir, 's-1.jsonl', 's-1', ['u:一', 'a:二', 'u:三', 'a:四'], Date.now())
    const r = await run(['--lines', '2'], dir)
    expect(r.code).toBe(0)
    const lines = 事件行(r.out)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^#4\b/)
    expect(lines[1]).toMatch(/^#5\b/)
    expect(lines.join('\n')).toContain('message/user')
    expect(lines.join('\n')).toContain('message/assistant')
    expect(r.out.join('\n')).toContain('s-1.jsonl') // 表头点明看的是哪个会话
  })

  it('缺省取当前目录**最近活动**的会话（同 `daluo ls` 的排序）', async () => {
    const dir = await tempDir()
    const old = Date.now() - 600_000
    await seedSession(dir, 'old.jsonl', 'old', ['u:旧'], old)
    await seedSession(dir, 'new.jsonl', 'new', ['u:新'], Date.now())
    const r = await run([], dir)
    expect(r.code).toBe(0)
    expect(r.out.join('\n')).toContain('new.jsonl')
    expect(事件行(r.out).join('\n')).toContain('新')
  })

  it('★ `--lines` 非法（0 / 非数字 / 缺值）⇒ 退出码 42，**不许静默退回缺省**', async () => {
    const dir = await tempDir()
    await seedSession(dir, 's-1.jsonl', 's-1', ['u:一'], Date.now())
    for (const argv of [['--lines', '0'], ['--lines', 'abc'], ['--lines']]) {
      const r = await run(argv, dir)
      expect(r.code, `argv=${JSON.stringify(argv)} 应当拒`).toBe(42)
      expect(r.err.join('\n')).toContain('--lines')
    }
  })

  it('显式给的会话文件不存在 ⇒ 退出码 42 + 人话（不静默当「空会话」）', async () => {
    const dir = await tempDir()
    const r = await run(['nope.jsonl'], dir)
    expect(r.code).toBe(42)
    expect(r.err.join('\n')).toContain('nope.jsonl')
  })

  it('无任何会话 ⇒ 一句提示 + 退出码 0（与 `daluo ls` 的空表同款）', async () => {
    const dir = await tempDir()
    const r = await run([], dir)
    expect(r.code).toBe(0)
    expect(r.out.join('\n')).toMatch(/无历史会话|没有会话/)
  })

  it('日志损坏（窗口内那条的校验和对不上）⇒ 退出码 4，不假装读到了', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 'broken.jsonl', 'broken', ['u:一'], Date.now())
    // 改掉最后一条事件的**内容**：JSON 仍合法、schema 也合法，只有 $sha256 对不上
    const text = (await readFile(file, 'utf8')).replace('"content":"一"', '"content":"壹"')
    await writeFile(file, text, 'utf8')
    const r = await run(['broken.jsonl'], dir)
    expect(r.code).toBe(4)
    expect(r.err.join('\n')).toMatch(/校验和|损坏|corrupt/i)
  })

  /**
   * 抢救读（2026-11-25）：同一条损坏日志，`--salvage` 要**读得出来**、并逐行说清跳了哪一行；
   * 而**真相读**（不带这个 flag）仍必须 exit 4——抢救通道不许削弱完整性纪律。
   */
  it('★ `--salvage`：坏行跳过并逐条报告，其余事件照常给（同一条文件，不带 flag 仍 exit 4）', async () => {
    const dir = await tempDir()
    const file = await seedSession(dir, 'broken2.jsonl', 'broken', ['u:一', 'u:二'], Date.now())
    const text = (await readFile(file, 'utf8')).replace('"content":"一"', '"content":"壹"')
    await writeFile(file, text, 'utf8')

    const 真相 = await run(['broken2.jsonl'], dir)
    expect(真相.code, '不带 --salvage ⇒ 仍是纪律档').toBe(4)

    const r = await run(['broken2.jsonl', '--salvage'], dir)
    expect(r.code, '抢救读是只读检视，不因坏行退出 4').toBe(0)
    const 正文 = r.out.join('\n')
    expect(正文).toContain('抢救读')
    expect(正文, '可读事件照常印出来').toMatch(/u:二|#/)
    expect(r.err.join('\n'), '逐行说清跳了第几行、为什么').toMatch(/跳过第 \d+ 行：.*校验和不匹配/)
    expect(r.err.join('\n'), '并说明没有改盘').toContain('被修改或删除')
  })

  it('`--salvage` 与 `--export` / `--repairs` / `--tree` 互斥（可与 --lines 同用）', async () => {
    const dir = await tempDir()
    await seedSession(dir, 'many2.jsonl', 'many', ['u:一'], Date.now())
    for (const 另一 of ['export', 'repairs', 'tree']) {
      const r = await run(['many2.jsonl', '--salvage', `--${另一}`], dir)
      expect(r.code, `--salvage --${另一} 应当互斥`).toBe(42)
    }
    const ok = await run(['many2.jsonl', '--salvage', '--lines', '1'], dir)
    expect(ok.code).toBe(0)
  })

  it(`缺省条数是 ${DEFAULT_LOG_LINES}（\`DEFAULT_LOG_LINES\`）——25 条里给最后 20 条`, async () => {
    const dir = await tempDir()
    const turns = Array.from({ length: 24 }, (_, i) => `u:第 ${i + 1} 条`)
    await seedSession(dir, 'many.jsonl', 'many', turns, Date.now())
    const r = await run([], dir)
    expect(r.code).toBe(0)
    const lines = 事件行(r.out)
    expect(lines).toHaveLength(DEFAULT_LOG_LINES)
    expect(lines.at(-1)).toMatch(/#25\b/)
    expect(lines[0]).toMatch(/#6\b/) // 25 − 20 + 1
  })
})

/**
 * 载荷摘要是**纯形状规则**（不按 `type` 分支）——它与 `web-ui.md` 的浏览器渲染表是**两个消费方**，
 * 不是同一份语义的两处实现。这条判据钉住「形状规则」本身：单键字符串直给、其余给 JSON 片段、超长截断。
 */
describe('载荷摘要', () => {
  const 基 = { sessionId: 's', ts: '2026-10-08T00:00:00.000Z' } as const

  it('★ 单键且值为字符串 ⇒ 直接给那个字符串（不裹 JSON 壳）', () => {
    expect(载荷摘要({ ...基, seq: 2, type: 'message/user', content: '你好' })).toBe('你好')
  })

  it('没有剩余字段 ⇒ 空串（而不是 `{}`）', () => {
    expect(载荷摘要({ ...基, seq: 1, type: 'session/created' })).toBe('')
  })

  it('其余形状 ⇒ JSON 片段，且截断到 120 字（末尾 …）', () => {
    const 长 = 载荷摘要({ ...基, seq: 3, type: 'message/assistant', content: [{ type: 'text', text: 'x'.repeat(500) }] })
    expect(长.endsWith('…')).toBe(true)
    expect(长).toHaveLength(121)
  })
})
