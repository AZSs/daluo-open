import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 终端面板的宿主面（spec/web-terminal.md）：开/写/读/增量/信号/收。
 *
 * 判据重心：**真的跑起来了**（命令的输出真能读到）、**边界**（cwd 越界 / 未知 id / 未知信号 / 写太大）、
 * **收尾**（关掉之后读是 404，服务关闭不留孤儿 shell——这最后一个用真 pid 探活）。
 * 与 core 那层分工：这里是**端点**的判据，终端机制本身在 `packages/core/test/terminal/` 里验。
 */
const dirs: string[] = []
afterEach(async () => {
  // Windows 上被终端进程占着的目录 rmdir 会 EBUSY；rm 的 retry 给句柄释放留时间（POSIX 上等价无操作）
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
  dirs.length = 0
})

async function startServer(): Promise<{ base: string; cookie: string; close: () => Promise<void>; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-term-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-term-cfg-'))
  dirs.push(cfg)
  const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd: dir, configHome: cfg })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base: `http://127.0.0.1:${port}`,
    cookie,
    dir,
    close: async () => {
      await new Promise<void>((resolve) => h.close(() => resolve()))
    },
  }
}

/** 等一个条件（真终端是异步的：别用固定 sleep 猜）。 */
async function waitFor(pred: () => Promise<boolean> | boolean, timeoutMs = 8_000): Promise<void> {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
}

describe('终端端点（spec/web-terminal.md）', () => {
  it('★ 开 → 写 → 读：命令的输出真能读到（走真 shell，不是回显）', async () => {
    const s = await startServer()
    try {
      const open = await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      expect(open.status).toBe(201)
      const created = (await open.json()) as { id: string; motd: string; pid: number | null; status: { kind: string } }
      expect(created.id).toMatch(/^term-/)
      expect(created.status.kind).toBe('running')
      expect(typeof created.pid, '真进程才有 pid').toBe('number')
      expect(created.motd, '启动那一段（banner + 提示符）在 motd 里').toBeTypeOf('string')

      const sent = await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: 'echo hi-from-endpoint' }),
      })
      expect(sent.status, '面板那条路写完就返回（不等就绪）').toBe(202)

      let text = ''
      await waitFor(async () => {
        const res = await fetch(`${s.base}/terminal/read?id=${created.id}&count=200`, { headers: { cookie: s.cookie } })
        const page = (await res.json()) as { text: string }
        text = page.text
        return text.includes('hi-from-endpoint')
      })
      expect(text).toContain('hi-from-endpoint')

      const closed = await fetch(`${s.base}/terminal/close`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id }),
      })
      expect((await closed.json()) as { closed: boolean }).toEqual({ closed: true })
      const again = await fetch(`${s.base}/terminal/read?id=${created.id}`, { headers: { cookie: s.cookie } })
      expect(again.status, '关掉之后这个 id 就没了').toBe(404)
    } finally {
      await s.close()
    }
  })

  it('★ 增量流：先给 motd，再一块块跟着吐；退出时发 status 帧', async () => {
    const s = await startServer()
    try {
      const created = (await (
        await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      ).json()) as { id: string }
      const stream = await fetch(`${s.base}/terminal/events?id=${created.id}`, { headers: { cookie: s.cookie } })
      expect(stream.headers.get('content-type')).toContain('text/event-stream')
      const reader = stream.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const frames: Record<string, unknown>[] = []
      const pump = async (): Promise<void> => {
        const { value, done } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let cut = buffer.indexOf('\n\n')
        while (cut >= 0) {
          const line = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6)) as Record<string, unknown>)
          cut = buffer.indexOf('\n\n')
        }
      }
      await pump()
      expect(frames[0]!.kind, '第一帧是整段回滚快照（重连幂等，页面上不会叠两份）').toBe('snapshot')
      await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: 'echo stream-me' }),
      })
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        await pump()
        if (frames.some((f) => typeof f.text === 'string' && (f.text as string).includes('stream-me'))) break
      }
      expect(frames.filter((f) => f.kind === 'chunk').length, '增量是**多帧**来的，不是一坨').toBeGreaterThan(0)
      expect(JSON.stringify(frames)).toContain('stream-me')
      // 退出：写 exit 让 shell 收工 → 随后的 status 帧必须如实说 exited
      await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: 'exit' }),
      })
      const exitDeadline = Date.now() + 8_000
      while (Date.now() < exitDeadline) {
        await pump()
        const status = frames.filter((f) => f.kind === 'status').pop() as { status?: { kind?: string } } | undefined
        if (status?.status?.kind === 'exited') break
      }
      const last = frames.filter((f) => f.kind === 'status').pop() as { status: { kind: string } }
      expect(last.status.kind, 'shell 真退出了（前端据此把面板画成「已退出」）').toBe('exited')
      await reader.cancel()
    } finally {
      await s.close()
    }
  })

  it('★ raw=1：给 xterm.js 的字节流保留清屏/光标寻址（行式那侧仍被净化）', async () => {
    const s = await startServer()
    try {
      const created = (await (
        await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      ).json()) as { id: string }

      /** 从一条 SSE 响应里收帧（两种流共用一个泵：测试只关心帧内容）。 */
      const pumpFrames = (body: ReadableStream<Uint8Array>): {
        pump: () => Promise<void>
        frames: Record<string, unknown>[]
        cancel: () => Promise<void>
      } => {
        const reader = body.getReader()
        const decoder = new TextDecoder()
        const frames: Record<string, unknown>[] = []
        let buffer = ''
        const pump = async (): Promise<void> => {
          const { value, done } = await reader.read()
          if (done) return
          buffer += decoder.decode(value, { stream: true })
          let cut = buffer.indexOf('\n\n')
          while (cut >= 0) {
            const line = buffer.slice(0, cut)
            buffer = buffer.slice(cut + 2)
            if (line.startsWith('data: ')) frames.push(JSON.parse(line.slice(6)) as Record<string, unknown>)
            cut = buffer.indexOf('\n\n')
          }
        }
        return { pump, frames, cancel: () => reader.cancel() }
      }

      const rawStream = await fetch(`${s.base}/terminal/events?id=${created.id}&raw=1`, { headers: { cookie: s.cookie } })
      const raw = pumpFrames(rawStream.body!)
      await raw.pump()
      expect(raw.frames[0]!.kind, '原始流的首帧也是整段快照（重开页面不叠屏）').toBe('snapshot')
      await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: 'printf "\\033[2J\\033[31mRAW\\n"' }),
      })
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline && !JSON.stringify(raw.frames).includes('\\u001b[2J')) {
        await raw.pump()
      }
      expect(JSON.stringify(raw.frames), '清屏序列原样到前端（xterm 自己解释）').toContain('\\u001b[2J')
      expect(JSON.stringify(raw.frames), 'SGR 也在').toContain('\\u001b[31m')

      // 行式那侧（同一个会话的 /terminal/read）：清屏序列已被净化器摘掉——两条消费面互不污染
      const page = (await (
        await fetch(`${s.base}/terminal/read?id=${created.id}&count=200`, { headers: { cookie: s.cookie } })
      ).json()) as { text: string }
      expect(page.text, '行式回滚里有可见文本（不是空流）').toContain('RAW')
      expect(page.text, '行式回滚里清屏序列已被摘掉').not.toContain('\u001b[2J')
      await raw.cancel()
    } finally {
      await s.close()
    }
  })

  it('★ 信号：只认清单里的；中断真的打得到前台命令', async () => {
    const s = await startServer()
    try {
      const created = (await (
        await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      ).json()) as { id: string }
      const send = (text: string) =>
        fetch(`${s.base}/terminal/send`, { method: 'POST', headers: { cookie: s.cookie }, body: JSON.stringify({ id: created.id, text }) })
      const readText = async (): Promise<string> => {
        const res = await fetch(`${s.base}/terminal/read?id=${created.id}&count=200`, { headers: { cookie: s.cookie } })
        return ((await res.json()) as { text: string }).text
      }
      await send('echo starting; sleep 30')
      await waitFor(async () => (await readText()).includes('starting'))
      // **等 sleep 真的起来再发信号**：看到 `starting` 只说明 echo 跑了，那一刻 sleep 可能还没 fork 出来
      // ——信号会打在 shell 上，sleep 随后照常跑满 30s（现场：中断后没有任何提示符、重试全排队）。
      // core 那层同样等了这一拍（那边有注释），这里是对称的。
      await new Promise((resolve) => setTimeout(resolve, 800))

      const bad = await fetch(`${s.base}/terminal/signal`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, signal: 'SIGWHATEVER' }),
      })
      expect(bad.status, '清单外的信号不认').toBe(400)
      const ok = await fetch(`${s.base}/terminal/signal`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, signal: 'SIGINT' }),
      })
      expect((await ok.json()) as { delivered: boolean }).toEqual({ delivered: true })
      // 中断之后**先等它回到提示符**再写（core 那层有 waitForPrompt，这里只能等一小拍）：
      // shell 收到 SIGINT 会丢掉已缓冲的输入行，紧接着写下去的那条会被一起丢掉（真终端里 Ctrl-C 同理）。
      await new Promise((resolve) => setTimeout(resolve, 600))
      // 中断之后 shell 还活着：再写一条能看到输出（丢了就重试）。
      // **给足窗口**：全量检查时机器负载高，中断的提示符 + 重试往返可能超出默认 8s（真跑见过一次偶发红）。
      // 超时**带上现场**（末尾输出 + 服务端报的状态）：只报「超时」看不出是 shell 死了还是输入被吞了。
      const 起点 = Date.now()
      let 看到 = false
      while (Date.now() - 起点 < 15_000) {
        await send('echo after-signal')
        await new Promise((resolve) => setTimeout(resolve, 250))
        if ((await readText()).includes('after-signal')) { 看到 = true; break }
      }
      if (!看到) {
        const 表 = (await (await fetch(`${s.base}/terminals`, { headers: { cookie: s.cookie } })).json()) as { terminals: { status: unknown }[] }
        throw new Error(`中断后发不进去（现场）：状态 ${JSON.stringify(表.terminals)}，末尾输出 ${JSON.stringify((await readText()).slice(-200))}`)
      }
    } finally {
      await s.close()
    }
  })

  /**
   * `/terminal/screen` 与 `/terminal/resize` 的判据（2026-11-11 补）。
   *
   * **为什么补**：拆分 `server.ts` 前做覆盖取证，把 `screen` 的响应体换成 `{}`、把 `resize` 整句删掉，
   * 414 个用例**全绿** —— 这两条路由此前一条判据都没有（`grep terminal/screen|terminal/resize test/` = 0 命中）。
   * 纯搬运最怕的正是这种「搬错也没人知道」的块。
   *
   * 断言刻意选**有分辨力**的输入：默认尺寸是 160×40（`TERMINAL_DEFAULTS`），这里改成 100×30 ——
   * 拿缺省值当期望会假绿（改了没改一个样）。
   */
  it('★ 屏幕视图 / 改尺寸：resize 真的换掉了屏幕的 cols/rows（不是记个 200 就算）', async () => {
    const s = await startServer()
    try {
      const created = (await (
        await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      ).json()) as { id: string; pty: boolean }

      // 未知 id：两条路由走同一道 404 门
      expect((await fetch(`${s.base}/terminal/screen?id=nope`, { headers: { cookie: s.cookie } })).status).toBe(404)

      const resized = await fetch(`${s.base}/terminal/resize`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, cols: 100, rows: 30 }),
      })
      expect(resized.status).toBe(200)
      expect((await resized.json()) as { ok: boolean }, 'resize 回执只有 ok（pty 位如实带）').toMatchObject({ ok: true })

      const screen = await fetch(`${s.base}/terminal/screen?id=${created.id}`, { headers: { cookie: s.cookie } })
      if (created.pty) {
        expect(screen.status).toBe(200)
        const view = (await screen.json()) as { cols: number; rows: number; lines: unknown[]; modes: Record<string, unknown> }
        expect({ cols: view.cols, rows: view.rows }, 'resize 打到了屏幕模型（缺省 160×40，这里必须是 100×30）')
          .toEqual({ cols: 100, rows: 30 })
        expect(Array.isArray(view.lines)).toBe(true)
        expect(typeof view.modes).toBe('object')
      } else {
        // 管道档没有屏幕：同一道门按「没有这个东西」如实回 501，不是 200 空对象
        expect(screen.status).toBe(501)
      }

      // 缺 cols/rows → 400；未知 id → 404（两条各自的门，别混成一个）
      const noArgs = await fetch(`${s.base}/terminal/resize`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id }),
      })
      expect(noArgs.status).toBe(400)
      expect(((await noArgs.json()) as { code: string }).code).toBe('bad-request')
      const ghost = await fetch(`${s.base}/terminal/resize`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: 'nope', cols: 80, rows: 24 }),
      })
      expect(ghost.status, '未知 id 先于缺参判（门在参数校验之前）').toBe(404)
    } finally {
      await s.close()
    }
  })

  it('★ 边界：cwd 越界 400、未知 id 404、缺 text 400、写太大 413', async () => {
    const s = await startServer()
    try {
      // cwd 走 /files 同一道路径门（只收工作区内的相对路径）
      const outside = await fetch(`${s.base}/terminal`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ cwd: '../../etc' }),
      })
      expect(outside.status, '相对 .. 在门的第一层就被拦').toBe(400)
      expect(((await outside.json()) as { code: string }).code).toBe('bad-request')
      const absolute = await fetch(`${s.base}/terminal`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ cwd: '/etc' }),
      })
      expect(absolute.status, '绝对路径也拒（同一个门）').toBe(400)
      expect(((await absolute.json()) as { code: string }).code).toBe('bad-request')
      const sub = await fetch(`${s.base}/terminal`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ cwd: '.' }),
      })
      expect(sub.status, '工作区内的相对路径放行').toBe(201)

      // **顺序**：先认 id（未知 id 一律 404），再看内容——所以下面几条都要用真会话的 id
      const unknown = await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: 'term-999', text: 'echo x' }),
      })
      expect(unknown.status, '未知 id：404（哪怕 text 也是空的）').toBe(404)
      const created = (await (
        await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
      ).json()) as { id: string }
      const noText = await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: '' }),
      })
      expect(noText.status).toBe(400)
      const tooBig = await fetch(`${s.base}/terminal/send`, {
        method: 'POST',
        headers: { cookie: s.cookie },
        body: JSON.stringify({ id: created.id, text: 'x'.repeat(70 * 1024) }),
      })
      expect(tooBig.status, '一次最多 64KiB').toBe(413)
      expect(((await tooBig.json()) as { code: string }).code, 'R3：同上').toBe('payload-too-large')
      await s.close()
    } catch (error) {
      await s.close()
      throw error
    }
  })

  it('★ 收尾：服务关闭要把长驻 shell 一起收掉（不留孤儿进程）', async () => {
    const s = await startServer()
    const created = (await (
      await fetch(`${s.base}/terminal`, { method: 'POST', headers: { cookie: s.cookie }, body: '{}' })
    ).json()) as { id: string; pid: number | null }
    expect(typeof created.pid).toBe('number')
    const pid = created.pid!
    // 开着的时候它是活的
    expect(() => process.kill(pid, 0), '开着的会话：进程在').not.toThrow()
    await s.close()
    // 收掉之后：ESRCH（进程不在了）。**这是「孤儿 shell」这道 bug 的真判据**（只看注册表是看不见的）
    await waitFor(() => {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        return true
      }
    })
  })
})
