import { appendFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { eventFrame, followSession, readChunk, resolveSessionFile } from '../src/events.ts'

/**
 * SSE 事件流（spec/web-transport.md §5）：三个纯/半纯部件单测——
 * **路径门**（与 /chat 的 logFile 同为用户输入决定文件路径的入口）、**帧格式**（注入面）、**只读完整行**（半个 JSON 不能出门）。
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

describe('resolveSessionFile：路径门（与 /chat 的 logFile 同为用户输入决定文件路径的入口）', () => {
  // 期望值用 join 构造：Windows 上 join 出反斜杠，此前硬编码 '/w/.daluo/sessions/…' 在 win32 假红
  const sessionsDir = join('/w/.daluo', 'sessions')

  it('正常文件名 → 解析到 sessions 目录下', () => {
    expect(resolveSessionFile(sessionsDir, 's-1.jsonl')).toBe(join(sessionsDir, 's-1.jsonl'))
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
  it('★ 会话目录里指向目录外的 *.jsonl 软链 → 拒（isWithinDir 的字符串短路挡不住它）', async (ctx) => {
    const dir = await tempDir()
    const sessions = join(dir, '.daluo', 'sessions')
    await mkdir(sessions, { recursive: true })
    const outside = join(dir, 'secret.jsonl')
    await writeFile(outside, `${JSON.stringify({ seq: 1, content: 'SECRET-EXTERNAL' })}\n`, 'utf8')
    try {
      await symlink(outside, join(sessions, 'evil.jsonl'))
    } catch (e) {
      // Windows 无管理员/开发者模式时建软链抛 EPERM：环境限制不是被测行为，显式跳过而非假失败
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw e
    }
    // `P1-43` 之后由 `isWithinDir` 本体（真身优先）先拦下 ⇒ 文案是「越界」；下面那道
    // `realpath` 校验成了纵深。三者**任一**成立都算拒（关键是不能放进来）。
    expect(() => resolveSessionFile(sessions, 'evil.jsonl')).toThrow(/越界|会话目录之外|符号链接/)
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
    // ★ 边界：`since` 的语义是「已收到的**最后一个** id」⇒ **恰好等于** since 的那帧也不发。
    // 缺这一条时 `<= since` 改成 `< since` 的变异测不出来（自审发现：原有断言只查了「更早的 1 不发」）。
    expect(frames.join('')).not.toContain('id: 2')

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

  it('★ 单次读取**尊重 max**（不是「一次读到底」）——内存与日志大小解耦的唯一保证', async () => {
    const file = join(await tempDir(), 'big.jsonl')
    await writeFile(file, 'x'.repeat(10_000))
    // 去上限的变异（`len = stats.size - offset`）会让第一条返回 10000 → 红
    expect(readChunk(file, 0, 1024, undefined).chunk?.length).toBe(1024)
    expect(readChunk(file, 1024, 4096, undefined).chunk?.length).toBe(4096)
    expect(readChunk(file, 9000, 4096, undefined).chunk?.length).toBe(1000) // 上限大于剩余 → 只给剩余
    expect(readChunk(file, 10_000, 1024, undefined).chunk).toBeUndefined() // 已读完 → 没有新字节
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

/**
 * 自审（第五轮）发现的三个缺陷——逐条固化成回归样本。
 * 三个都不是「没测到」，而是**测试方式选错了**：初版用例只走 `followSession` 且不带 `canAccept`，
 * 于是限速（只有真实载体才有队列上限）与「合法 JSON 非对象」都没进过门槛。
 */
describe('自审发现的三个缺陷（回归样本）', () => {
  async function waitFor(cond: () => boolean, timeoutMs = 4000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!cond() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    if (!cond()) throw new Error('waitFor 超时')
  }

  it('★ 合法 JSON 但不是事件对象（null / 数字）→ 跳过并继续，不炸整条流', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-null.jsonl')
    await writeFile(file, [
      JSON.stringify({ seq: 1, type: 'a' }),
      'null',   // ← 初版：JSON.parse 成功 → 取 .seq 抛 TypeError → 整条流 reject，
      '42',     //   经端点又被 .catch 吞成「干净的 EOF」，之后的事件全丢且客户端无从察觉
      JSON.stringify({ seq: 2, type: 'b' }),
      JSON.stringify({ seq: 3, type: 'c' }),
    ].join('\n') + '\n')
    const frames: string[] = []
    const ac = new AbortController()
    await followSession(file, {
      onFrame: (f) => {
        frames.push(f)
        if (frames.filter((x) => x.startsWith('id: ')).length >= 3) ac.abort()
      },
      signal: ac.signal,
      pollMs: 5,
    })
    expect(frames.filter((f) => f.startsWith('id: ')).map((f) => f.split('\n')[0]))
      .toEqual(['id: 1', 'id: 2', 'id: 3'])
    // 跳过**不再静默**：坏行留一条注释帧（EventSource 客户端忽略，人看得见丢在哪）
    expect(frames.join('')).toContain('skipped malformed line (not-an-event-object)')
  })

  /** 起一条跟随流，读到首帧后破坏文件，断言能重置游标并读到新事件（两种情况共用）。 */
  async function assertResyncOnBreach(file: string, breach: () => Promise<void>): Promise<void> {
    await writeFile(file, JSON.stringify({ seq: 1, type: 'a' }) + '\n') // 21 字节
    const seen: number[] = []
    let resets = 0
    const ac = new AbortController()
    const done = followSession(file, {
      onFrame: (f) => {
        const m = f.match(/^id: (\d+)/)
        if (m?.[1] !== undefined) seen.push(Number(m[1]))
      },
      signal: ac.signal,
      pollMs: 10,
      onReset: () => { resets += 1 },
    })
    await waitFor(() => seen.length === 1)
    await breach()
    await waitFor(() => seen.includes(9))
    ac.abort()
    await done
    expect(resets).toBeGreaterThan(0)
    expect(seen).toContain(9)
  }

  it('★ 跟随中**原地截断**（同 inode，文件变短）→ 游标重置（不停摆也不静默丢帧）', async () => {
    const file = join(await tempDir(), 's-trunc.jsonl')
    // 新内容 15 字节 < 已读 offset(21) ⇒ 只有「大小 < offset」这条能发现
    await assertResyncOnBreach(file, () => writeFile(file, JSON.stringify({ seq: 9, t: 1 }) + '\n'))
  })

  it('★ 跟随中**文件被轮换**（删掉重写 → 新 inode，且新文件不更短）→ 同样重置', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-rot.jsonl')
    // 新内容 28 字节 > offset(21) ⇒ 大小这条发现不了，只有 `dev:ino` 变了能发现
    await assertResyncOnBreach(file, async () => {
      await rm(file)
      await writeFile(file, JSON.stringify({ seq: 9, type: 'zzzzzzzz' }) + '\n')
    })
  })

  it('★ 背压靠**唤醒**而不是轮询：pollMs=250 下 200 条也要秒级发完', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-fast.jsonl')
    await writeFile(file, Array.from({ length: 200 }, (_, i) => JSON.stringify({ seq: i + 1, type: 't' })).join('\n') + '\n')
    const ids: number[] = []
    let credit = 1 // 模拟 HWM=1：每发一帧扣一格，消费者读走才补回来
    const started = Date.now()
    const ac = new AbortController()
    const done = followSession(file, {
      onFrame: (f) => {
        credit -= 1
        const m = f.match(/^id: (\d+)/)
        if (m?.[1] !== undefined) ids.push(Number(m[1]))
      },
      signal: ac.signal,
      canAccept: () => credit > 0,
      // 载体侧「消费者读走了」→ 补一格并唤醒
      nextDemand: async () => { credit = 1; await new Promise((r) => setImmediate(r)) },
      pollMs: 250, // ← 关键：轮询路径下 200 帧 = 200×250ms = 50 秒
    })
    await waitFor(() => ids.length === 200)
    ac.abort()
    await done
    expect(ids).toHaveLength(200)
    // 阈值 10s 仍远低于轮询路径（200×250ms=50s），判据不失真；此前 3s 在 Windows 上擦线
    // （唤醒路径实测 ~3.05s——setImmediate 调度粒度比 POSIX 粗），慢机器上假红。
    expect(Date.now() - started).toBeLessThan(10_000)
  })
})
