import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { eventFrame, followSession, resolveSessionFile } from '../src/events.ts'

/**
 * SSE 事件流（spec/web-transport.md §5）：三个纯/半纯部件单测——
 * **路径门**（唯一由用户输入决定文件路径的地方）、**帧格式**（注入面）、**只读完整行**（半个 JSON 不能出门）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-events-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('resolveSessionFile：路径门（用户输入唯一能指定文件路径的入口）', () => {
  const sessionsDir = '/w/.daluo/sessions'

  it('正常文件名 → 解析到 sessions 目录下', () => {
    expect(resolveSessionFile(sessionsDir, 's-1.jsonl')).toBe('/w/.daluo/sessions/s-1.jsonl')
  })

  // 注：URL 编码形态（`..%2F…`）**不在这层测**——它是 `?session=` 的编码问题，`URLSearchParams` 会先解码，
   // 到这里的已经是 `../…`（被下面的 basename 门拦住）。真实编码形态由 server 集成用例钉（见 server.test.ts）。
  it('★ 越界一律拒（不静默回落——回落会让误配/探测看不出来）', () => {
    for (const bad of [
      '../config.json',
      '../../etc/passwd',
      'sub/s-1.jsonl',
      '/etc/passwd',
      's-1.jsonl/../../x.jsonl',
      's-1.txt',        // 非 .jsonl
      's-1.jsonl.bak',
      '',
    ]) {
      expect(() => resolveSessionFile(sessionsDir, bad), JSON.stringify(bad)).toThrow()
    }
  })
})

describe('resolveSessionFile：符号链接（2026-09-15 自审证伪过）', () => {
  it('★ 会话目录里指向目录外的 *.jsonl 软链 → 拒（isWithinDir 的字符串短路挡不住它）', async () => {
    const dir = await tempDir()
    const sessions = join(dir, '.daluo', 'sessions')
    await mkdir(sessions, { recursive: true })
    const outside = join(dir, 'secret.jsonl')
    await writeFile(outside, `${JSON.stringify({ seq: 1, content: 'SECRET-EXTERNAL' })}\n`, 'utf8')
    await symlink(outside, join(sessions, 'evil.jsonl'))
    expect(() => resolveSessionFile(sessions, 'evil.jsonl')).toThrow(/会话目录之外|符号链接/)
    // 对照：目录内**真实**文件仍可解析
    await writeFile(join(sessions, 'ok.jsonl'), '{}\n', 'utf8')
    expect(resolveSessionFile(sessions, 'ok.jsonl')).toBe(join(sessions, 'ok.jsonl'))
  })
})

describe('eventFrame：SSE 帧', () => {
  it('id = 事件 seq；data = 单行 JSON（换行被 JSON 转义 ⇒ 正文里的换行不可能截断帧）', () => {
    const frame = eventFrame({
      sessionId: 's1', seq: 7, ts: '2026-09-15T00:00:00.000Z', type: 'message/user',
      content: '第一行\n第二行', // ★ 注入面：带换行的正文
    })
    expect(frame.startsWith('id: 7\n')).toBe(true)
    const dataLine = frame.split('\n').find((l) => l.startsWith('data: '))!
    expect(dataLine).not.toContain('\n')
    expect(JSON.parse(dataLine.slice('data: '.length))).toMatchObject({ seq: 7, content: '第一行\n第二行' })
    expect(frame.endsWith('\n\n')).toBe(true) // 帧以空行结束
  })
})

/** 等到条件成立或超时（用于流式断言；不 sleep 固定时长以免慢机器假红）。 */
async function waitFor(pred: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
}

const seqOf = (frame: string): number => Number(/id: (\d+)/.exec(frame)![1])

describe('followSession：完整性（2026-09-15 自审证伪过「只发 1 帧」的回归）', () => {
  const line = (seq: number): string =>
    JSON.stringify({ sessionId: 's1', seq, ts: 't', type: 'message/user', content: `m${seq}` })

  it('★ 不丢帧：300 条日志 → 收到 300 帧且 seq 连续（旧实现只发出 1 帧）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const N = 300
    await writeFile(file, Array.from({ length: N }, (_, i) => line(i + 1)).join('\n') + '\n', 'utf8')
    const ids: number[] = []
    const ac = new AbortController()
    const done = followSession(file, { onFrame: (f) => ids.push(seqOf(f)), signal: ac.signal, pollMs: 5 })
    await waitFor(() => ids.length >= N)
    ac.abort()
    await done
    expect(ids).toEqual(Array.from({ length: N }, (_, i) => i + 1)) // 逐条对，不只「有帧」
  })

  it('★ 接受门**每帧**都问一次（不是只在块开始问）——慢消费者下队列不被整块灌满', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    // 一次能读到的 60 条（同一块内）——若只在块开始问一次，60 条会全灌进队列
    await writeFile(file, Array.from({ length: 60 }, (_, i) => line(i + 1)).join('\n') + '\n', 'utf8')
    const ids: number[] = []
    const ac = new AbortController()
    const done = followSession(file, {
      onFrame: (f) => ids.push(seqOf(f)),
      signal: ac.signal,
      pollMs: 5,
      // 按**已发出的帧数**限流（不能按「被问了几次」：外层循环也会问一次）
      canAccept: () => ids.length < 2,
    })
    await new Promise((r) => setTimeout(r, 200))
    ac.abort()
    await done
    expect(ids).toEqual([1, 2]) // 严格 2 帧：第 3 帧前那次询问被拒
  })

  it('★ 背压停车期间不发、恢复后从停的地方续上（不丢不重）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const N = 200
    await writeFile(file, Array.from({ length: N }, (_, i) => line(i + 1)).join('\n') + '\n', 'utf8')
    let full = true // 消费者队列满（初值即满：不应发任何帧）
    const ids: number[] = []
    const ac = new AbortController()
    const done = followSession(file, { onFrame: (f) => ids.push(seqOf(f)), signal: ac.signal, pollMs: 5, canAccept: () => !full })
    await new Promise((r) => setTimeout(r, 150))
    expect(ids).toEqual([]) // 满的时候**一帧都不发**（也不读）
    full = false // 消费者开始读 → 恢复
    await waitFor(() => ids.length >= N)
    ac.abort()
    await done
    expect(ids).toEqual(Array.from({ length: N }, (_, i) => i + 1))
  })

  it('★ 跨 256KiB 读边界的多字节字符不被切断（旧实现出 U+FFFD）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const big = '中'.repeat(150_000) // 450KB 字节：读边界 262144 恰好落在某个汉字中间
    await writeFile(file, `${JSON.stringify({ sessionId: 's1', seq: 1, ts: 't', type: 'message/user', content: big })}\n`, 'utf8')
    const frames: string[] = []
    const ac = new AbortController()
    const done = followSession(file, { onFrame: (f) => frames.push(f), signal: ac.signal, pollMs: 5 })
    await waitFor(() => frames.length >= 1, 5000)
    ac.abort()
    await done
    const data = frames[0]!.split('\n').find((l) => l.startsWith('data: '))!.slice('data: '.length)
    expect(data).not.toContain('\uFFFD')
    expect((JSON.parse(data) as { content: string }).content).toBe(big) // 逐字一致，不是「长度差不多」
  })
})

describe('followSession：重放 + 跟随（只读完整行）', () => {
  it('★ 从 since 重放，再跟随追加；半个 JSON 不出门', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const e = (seq: number, type = 'message/user') => JSON.stringify({ sessionId: 's1', seq, ts: 't', type, content: `m${seq}` })
    await writeFile(file, [e(1), e(2), e(3)].join('\n') + '\n', 'utf8')

    const frames: string[] = []
    const ac = new AbortController()
    const done = followSession(file, { since: 2, onFrame: (f) => frames.push(f), signal: ac.signal, pollMs: 30 })
    // 等重放（seq 3 之后就没有了）
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).toContain('id: 3')
    expect(frames.join('')).not.toContain('id: 1') // since=2 ⇒ 从 2 之后发（不重发旧帧）

    // 追加：先写**半个 JSON**（不能出门），再补完
    const half = e(4)
    await appendFile(file, half.slice(0, 12), 'utf8')
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).not.toContain('id: 4') // 半个 JSON 不发
    await appendFile(file, half.slice(12) + '\n', 'utf8')
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).toContain('id: 4') // 补完就发

    // 再追加一条 → 也发
    await appendFile(file, e(5) + '\n', 'utf8')
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).toContain('id: 5')

    ac.abort()
    await done // 断连后 followSession 必须结束（不悬挂）
  })

  it('文件还不存在时等待（UI 常在会话创建前订阅），出现后照常发', async () => {
    const dir = await tempDir()
    const file = join(dir, 'later.jsonl')
    const frames: string[] = []
    const ac = new AbortController()
    const done = followSession(file, { onFrame: (f) => frames.push(f), signal: ac.signal, pollMs: 30 })
    await new Promise((r) => setTimeout(r, 80))
    expect(frames).toEqual([]) // 还没文件：不报错、不退出
    await writeFile(file, JSON.stringify({ sessionId: 's1', seq: 1, ts: 't', type: 'message/user', content: 'x' }) + '\n', 'utf8')
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).toContain('id: 1')
    ac.abort()
    await done
  })

  it('★ 坏行（半截被截断/非 JSON）不炸整条流：跳过并继续', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await writeFile(file, 'not-json\n' + JSON.stringify({ sessionId: 's1', seq: 1, ts: 't', type: 'message/user', content: 'ok' }) + '\n', 'utf8')
    const frames: string[] = []
    const ac = new AbortController()
    const done = followSession(file, { onFrame: (f) => frames.push(f), signal: ac.signal, pollMs: 30 })
    await new Promise((r) => setTimeout(r, 120))
    expect(frames.join('')).toContain('id: 1') // 坏行之后仍照常发
    ac.abort()
    await done
  })
})
