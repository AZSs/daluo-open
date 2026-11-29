/**
 * **内联模式的真闭环**（spec/tui.md 刀95）：默认普通屏、历史进终端 scrollback、内容自上而下。
 *
 * 为什么必须真起 pty + 屏幕模型：这一刀的两条命根子都是**终端层面**的事实——
 * ① 启动时**不许**发 `\x1b[?1049h`（备用屏会把用户启动前那几行整体藏掉）；
 * ② 已定稿的内容必须真的落进 scrollback（`@xterm/headless` 的 buffer 能读到 `baseY` 之前那些行）。
 * 单测能钉住切分（`tui-inline.test.ts`），但钉不住「写出去之后有没有重复/丢行」。
 *
 * 与 `tui-interactive-e2e.test.ts` 的分工：那一片继续为 `--fullscreen` 守门（末帧=整屏那套判据），
 * 这一片只量内联模式**多出来的**那几条不变量，不重抄那 4000 行。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { TerminalScreen } from '../../terminal/src/screen.ts'

const require = createRequire(import.meta.url)
interface PtyLike {
  onData: (cb: (d: string) => void) => void
  write: (d: string) => void
  kill: () => void
}
const pty = ((): { spawn: (file: string, args: string[], opts: Record<string, unknown>) => PtyLike } | null => {
  try { return require('node-pty') as never } catch { return null }
})()

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const CLI = join(ROOT, 'packages', 'cli', 'src', 'run.ts')
const MOCK = join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'mock-llm.mjs')
const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })
const 去色 = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')

const dirs: string[] = []
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 起一次真 CLI + 真 mock LLM；`before` 在 TUI 之前打印到**普通屏**（判「没被清掉」的那行）。 */
async function 起面板(o: {
  argv?: string[]
  mode?: string
  cols?: number
  rows?: number
  before?: string
}): Promise<{
  raw: () => string
  写: (s: string) => void
  等: (pred: (s: string) => boolean, ms: number, label: string) => Promise<void>
  全行: () => Promise<string[]>
  关: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-inline-e2e-'))
  dirs.push(dir)
  const home = join(dir, 'home')
  const mock: ChildProcess = spawn(process.execPath, [MOCK, o.mode ?? 'text'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  })
  const port = await new Promise<number>((res, rej) => {
    let b = ''
    mock.stdout!.on('data', (c: Buffer) => {
      b += c.toString()
      const m = /127\.0\.0\.1:(\d+)/.exec(b)
      if (m) res(Number(m[1]))
    })
    setTimeout(() => rej(new Error(`mock-llm 没就绪：${b}`)), 10_000)
  })
  const before = o.before ?? ''
  const cmd = `${before === '' ? '' : `echo ${before}; `}exec "${process.execPath}" "${CLI}" tui --trust ${(o.argv ?? []).join(' ')}`
  const term = pty!.spawn('bash', ['-c', cmd], {
    name: 'xterm-256color',
    cols: o.cols ?? 100,
    rows: o.rows ?? 30,
    // **测试自己的临时工作区**：会话落在 `<cwd>/.daluo/sessions`，用仓库根会把 e2e 会话写进用户的
    // 工作区（实测每跑一次 `npm run check` 就留一对「你好 / 给一段长的」）。
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TERM: 'xterm-256color',
      XDG_CONFIG_HOME: join(home, '.config'),
      DALUO_LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm',
    },
  })
  let out = ''
  term.onData((d) => { out += d })
  return {
    raw: () => out,
    写: (s) => { term.write(s) },
    等: async (pred, ms, label) => {
      const t0 = Date.now()
      while (Date.now() - t0 < ms) {
        if (pred(去色(out))) return
        await sleep(50)
      }
      throw new Error(`等不到「${label}」；尾部：${JSON.stringify(去色(out).slice(-1500))}`)
    },
    全行: async () => {
      const screen = await TerminalScreen.create({ cols: o.cols ?? 100, rows: o.rows ?? 30, scrollback: 4000 })
      if (screen === null) throw new Error('拿不到 @xterm/headless，屏幕模型不可用')
      screen.write(out)
      await sleep(300)
      const lines = screen.allLines()
      screen.dispose()
      return lines
    },
    关: async () => {
      term.kill()
      mock.kill()
    },
  }
}

describe.skipIf(pty === null)('内联模式真闭环（spec/tui.md 刀95）', () => {
  it('[AC-10] 默认不进备用屏：启动前的内容还在，对话自上而下写进 scrollback', async () => {
    const p = await 起面板({ before: 'BEFORE-MARK' })
    try {
      await p.等((s) => s.includes('› '), 20_000, 'TUI 起手输入区')
      p.写('你好')
      await p.等((s) => s.includes('› 你好'), 8_000, '输入区出现「你好」')
      p.写('\r')
      await p.等((s) => s.includes('干完了'), 20_000, '模型回复上屏')
      await sleep(400)

      expect(p.raw(), '默认模式不许进备用屏').not.toContain('\u001b[?1049h')
      const 行 = await p.全行()
      const 文 = 行.join('\n')
      expect(文, '启动前那一行必须还在（普通屏没被替换）').toContain('BEFORE-MARK')
      expect(文, '用户那句话进了历史').toContain('❯ 你好')
      expect(文, '回复进了历史').toContain('干完了')
      const 序 = ['BEFORE-MARK', '❯ 你好', '干完了'].map((s) => 文.indexOf(s))
      expect(序, `顺序必须是自上而下：${序.join(',')}`).toEqual([...序].sort((a, b) => a - b))
      expect(文, '表头只印一次').toContain('daluo TUI')
    } finally {
      await p.关()
    }
  }, 60_000)

  it('[AC-10] --fullscreen 仍然进备用屏（保留的能力没有被改掉）', async () => {
    const p = await 起面板({ argv: ['--fullscreen'], before: 'BEFORE-MARK' })
    try {
      await p.等((s) => s.includes('› '), 20_000, 'TUI 起手输入区')
      await p.等(() => p.raw().includes('\u001b[?1049h'), 8_000, '进入备用屏')
      expect(p.raw()).toContain('\u001b[?1049h')
    } finally {
      await p.关()
    }
  }, 60_000)

  it('[AC-11] 长回复整体进 scrollback，且每一行只出现一次（提交与动态区不重复）', async () => {
    const p = await 起面板({ mode: 'long' })
    try {
      await p.等((s) => s.includes('› '), 20_000, 'TUI 起手输入区')
      p.写('给一段长的')
      await p.等((s) => s.includes('› 给一段长的'), 8_000, '输入区出现指令')
      p.写('\r')
      await p.等((s) => s.includes('LONG-40'), 25_000, '长回复最后一行上屏')
      await sleep(500)

      const 行 = await p.全行()
      const 文 = 行.join('\n')
      // 长回复 40 行 > 终端 30 行：必须整段落进 scrollback（屏幕模型能读到 baseY 之前的行）
      expect(文).toContain('LONG-1')
      expect(文).toContain('LONG-40')
      // 逐行数出现次数：动态区里被擦掉的预览行不许留在 buffer 里（留下就是重复打印）。
      // 按**整行**比对——`includes('LONG-1')` 会把 `LONG-11…19` 一起算进来（第一版就是这么误报的）。
      for (const n of [1, 20, 40]) {
        const 次 = 行.filter((l) => l.trim() === `• LONG-${String(n)}`).length
        expect(次, `LONG-${String(n)} 出现了 ${String(次)} 次`).toBe(1)
      }
    } finally {
      await p.关()
    }
  }, 90_000)
})
