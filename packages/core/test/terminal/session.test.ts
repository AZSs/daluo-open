import { describe, expect, it } from 'vitest'

import {
  CONTROLLED_PROMPT,
  PROMPT_MARKER_PREFIX,
} from '../../src/terminal/sanitize.ts'
import {
  TERMINAL_DEFAULTS,
  TERMINAL_SHELL_ARGS,
  TerminalSession,
  controlledTerminalEnv,
  terminalLaunchSpec,
} from '../../src/terminal/session.ts'

/**
 * 终端会话（spec/web-terminal.md；对齐 dsh `terminal-bash`）。
 *
 * 判据分两层：
 * · **纯函数**（启动规格 / 受控环境）——直接比对值，跨平台可跑；
 * · **真会话**（spawn 一个 shell）：走真 PTY（`script`）验「提示符标记 → 就绪」「写出去了」「中断打得到
 *   前台命令」「回滚分页」「关掉进程组」。Windows 上 `script(1)` 不在 ⇒ 那几条 skip（与仓库里
 *   `skipIf(!isDarwin())` 的惯例一致），纯函数那层照跑。
 */

const POSIX = process.platform === 'darwin' || process.platform === 'linux'
const SHELL = process.platform === 'win32' ? 'bash.exe' : '/bin/bash'

/** 起一个测试用会话（超时压短：判据不该为了等 30s 的就绪上限坐住）。 */
async function session(overrides: Partial<Parameters<typeof TerminalSession.create>[0]> = {}) {
  return TerminalSession.create({
    id: 'test',
    shell: SHELL,
    idleSilenceMs: 300,
    timeoutMs: 8_000,
    disposeGraceMs: 500,
    ...overrides,
  })
}

/** 等条件成立（真会话是异步的，别用固定 sleep 猜）。 */
async function waitFor(pred: () => boolean, timeoutMs = 6_000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

describe('终端启动规格与受控环境（纯函数）', () => {
  it('★ 启动规格 = 管道直连 bash -i，**不借 PTY**（实测：macOS script 在管道下起不来）', () => {
    // 实测（2026-09-18）：/usr/bin/script 在 stdio:pipe 下立刻退出 ——
    //   script: tcgetattr/ioctl: Operation not supported on socket
    // 而 bash -i 直连管道时：命令输出、提示符（stderr）、提示符标记（ESC ] 133;D;）一个不少。
    const spec = terminalLaunchSpec({ shell: '/bin/bash', shellArgs: TERMINAL_SHELL_ARGS })
    expect(spec.command).toBe('/bin/bash')
    expect(spec.args).toEqual(['--noprofile', '--norc', '-i'])
    expect(spec.pty, '明知可以借 PTY 而选择不借：行式契约不要回显与 TUI').toBe(false)
    // 平台不参与这个决定（Windows 上 bash.exe 同样是管道直连）——签名里没有 platform 就是这个意思
    expect(Object.keys(spec).sort()).toEqual(['args', 'command', 'pty'])
  })

  it('★ 受控环境：标记走 PROMPT_COMMAND（提示符之前跑）、PS1 由我们给、TERM=dumb', () => {
    const env = controlledTerminalEnv({ base: { HOME: '/tmp/home', PATH: '/usr/bin', EMPTY: undefined }, rows: 40, cols: 160, extra: { DALUO_X: '1' } })
    expect(env.PS1).toBe(CONTROLLED_PROMPT)
    expect(env.PROMPT_COMMAND, 'OSC 133;D; 用 printf 吐：\\033 ] 133;D; \\007').toBe(`printf '\\033]${PROMPT_MARKER_PREFIX}\\007'`)
    expect(env.TERM, '行式渲染器：颜色/光标序列都会被摘掉，让程序照屏宽排是白费').toBe('dumb')
    expect(env.HOME).toBe('/tmp/home')
    expect(env.EMPTY, 'undefined 的环境变量不塞进去（塞进去是字符串 "undefined"）').toBeUndefined()
    expect(env.COLUMNS, '没有 PTY 可设行列 ⇒ 导出这两个（advisory）').toBe('160')
    expect(env.LINES).toBe('40')
    expect(env.DALUO_X, '额外变量最后覆盖').toBe('1')
  })

  it('★ 缺省值与上游 schema 同值（改了要一起改：这些数决定等多久、留多少）', () => {
    expect(TERMINAL_DEFAULTS.rows).toBe(40)
    expect(TERMINAL_DEFAULTS.cols).toBe(160)
    expect(TERMINAL_DEFAULTS.scrollbackLines).toBe(10_000)
    expect(TERMINAL_DEFAULTS.scrollbackMaxBytes).toBe(4 * 1024 * 1024)
    expect(TERMINAL_DEFAULTS.maxReadBytes).toBe(256 * 1024)
    expect(TERMINAL_DEFAULTS.pollIntervalMs).toBe(50)
    expect(TERMINAL_DEFAULTS.idleSilenceMs).toBe(3_000)
    expect(TERMINAL_DEFAULTS.timeoutMs).toBe(30_000)
    expect(TERMINAL_DEFAULTS.disposeGraceMs).toBe(3_000)
  })
})

describe.skipIf(!POSIX)('终端会话（真进程 + 管道直连 bash -i）', () => {
  it('★ 就绪靠提示符标记（不是「输出停了」）：create 拿到 motd，send 看到命令的输出', async () => {
    const t = await session()
    try {
      expect(t.status()).toEqual({ kind: 'running' })
      const op = t.send('echo hi-from-terminal')
      const result = await op.done
      expect(result.viewport).toContain('hi-from-terminal')
      expect(result.waitReason, '看见标记 ⇒ stdin_read（就绪是判出来的，不是等出来的）').toBe('stdin_read')
      expect(result.sessionStatus.kind).toBe('running')
      expect(t.motd, 'motd = 就绪那刻的启动输出').toBeDefined()
    } finally {
      await t.dispose()
    }
  })

  it('★ 上一条命令留下的提示符标记**不会**把这次 send 提前结掉（实测踩到的竞态）', async () => {
    const t = await session()
    try {
      // 面板那条路：写完不等就绪 ⇒ 它那个提示符标记可能还在飞
      t.write('echo first\n')
      await waitFor(() => t.read().text.includes('first'))
      // 紧接着 send：只看标记的实现会在这里把「还没开始跑」判成「跑完了」（就绪是上一条的）
      const op = t.send('for i in 1 2 3 4 5 6 7 8 9 10; do echo mark-$i; done')
      const result = await op.done
      expect(result.waitReason).toBe('stdin_read')
      expect(result.viewport, '我们的命令真的跑完了才落定').toContain('mark-10')
    } finally {
      await t.dispose()
    }
  })

  it('★ 首屏是**一个**干净的提示符：没有重复提示符、没有 macOS 的弃用提示（用户贴回来的那三行）', async () => {
    // 用户原话就是把这两行贴回来的：
    //   The default interactive shell is now zsh. …  daluo> daluo>
    // 两条来源不同：弃用提示是 macOS bash 3.2 自己吐的（用 BASH_SILENCE_DEPRECATION_WARNING 关掉，
    // 实测关得掉）；重复的提示符是**我们启动注入那条命令**带来的（收成一个，留一个等着输入）。
    // 连开 3 次：这条曾经时灵时不灵（标记与提示符正文是两次写，不等就会漏）。
    for (let i = 0; i < 3; i += 1) {
      const t = await session()
      try {
        expect(t.motd, '不许出现弃用提示').not.toContain('default interactive shell')
        expect(t.motd, '不许出现连着的两个提示符').not.toContain(`${CONTROLLED_PROMPT.trim()} ${CONTROLLED_PROMPT.trim()}`)
        expect(t.motd.trim(), '首屏就是一个提示符').toBe(CONTROLLED_PROMPT.trim())
      } finally {
        await t.dispose()
      }
    }
  })

  it('★ 静默命令（没有输出）也由哨兵判就绪：不必等 idle 那一档', async () => {
    // idleSilenceMs 故意设得很大：要是靠「输出停了」判，这条会等满 5s
    const t = await session({ idleSilenceMs: 5_000 })
    try {
      const start = Date.now()
      const result = await t.send('true').done
      expect(result.waitReason).toBe('stdin_read')
      expect(Date.now() - start, '远小于 idleSilenceMs ⇒ 就绪是哨兵判的').toBeLessThan(2_000)
    } finally {
      await t.dispose()
    }
  })

  it('★ 用户那条路不等就绪：write + onOutput 来一块画一块', async () => {
    const t = await session()
    try {
      let seen = ''
      const off = t.onOutput((chunk) => {
        seen += chunk.text
      })
      expect(seen, '订阅之前已经在流里的是 motd 那一段，不从订阅点补').toBe('')
      t.write('echo streamed\n')
      await waitFor(() => seen.includes('streamed'))
      off()
      const after = seen
      t.write('echo later\n')
      await waitFor(() => t.read().text.includes('later'))
      expect(seen, '退订之后不再收到').toBe(after)
    } finally {
      await t.dispose()
    }
  })

  it('★ 中断打得到前台命令（SIGINT 发给进程组）：sleep 被打断，shell 还活着', async () => {
    const t = await session()
    try {
      // `echo starting` 先给我们一个**看得见的**信号：看见它 = 这一行已经跑到 sleep 了
      t.write('echo starting; sleep 30\n')
      await waitFor(() => t.read().text.includes('starting'))
      // 让 sleep 真的起来（它自己不出声，只能等）：**等足**——机器负载高时 bash 读到这行、fork 出 sleep
      // 可能不止几十毫秒，早了会让信号打空（真跑时见过一次：全量检查里这一条偶发红）。
      await new Promise((resolve) => setTimeout(resolve, 800))
      expect(t.signal('SIGINT'), '信号送出去了').toBe(true)
      // **中断之后先等它回到提示符**：实测 bash 收到 SIGINT 会丢掉已缓冲的输入行（真终端里 Ctrl-C 同义），
      // 不等就写下去，那一条可能被一起丢掉（表现：中断后那条命令没有输出）。
      expect(await t.waitForPrompt(8_000), '中断后 shell 回到提示符').toBe('stdin_read')
      // 中断真的打到了：下一条命令不必等满 30s 就能跑完（send 自己带超时兜底，红了会给出 waitReason）
      const op = t.send('echo after-interrupt', { timeoutMs: 8_000 })
      const result = await op.done
      expect(result.waitReason, '中断生效 ⇒ 下一条命令很快就绪（不是等到超时）').toBe('stdin_read')
      expect(result.viewport, '中断后 shell 仍能跑下一条命令').toContain('after-interrupt')
      expect(result.sessionStatus.kind, '顶层 shell 没被一起杀掉').toBe('running')
    } finally {
      await t.dispose()
    }
  })

  it('★ 回滚是有界的、分页按「相对最新行的偏移」', async () => {
    const t = await session({ scrollbackLines: 40 })
    try {
      const op = t.send('for i in 1 2 3 4 5 6 7 8 9 10; do echo line-$i; done')
      await op.done
      const all = t.read({ count: 100 })
      expect(all.text).toContain('line-10')
      expect(all.totalLines).toBeGreaterThan(10)
      const page = t.read({ count: 3 })
      expect(page.text.split('\n').length, '要 3 行就给 3 行').toBe(3)
      expect(page.lineBegin, '最新页的起点偏移是 0').toBe(0)
      expect(page.lineEnd).toBe(3)
      const older = t.read({ offset: 3, count: 3 })
      expect(older.lineBegin).toBe(3)
      expect(older.text).not.toBe(page.text)
    } finally {
      await t.dispose()
    }
  })

  it('★ dispose 关掉进程组：状态转 exited，之后再写也没有输出', async () => {
    const t = await session()
    await new Promise((resolve) => setTimeout(resolve, 200))
    await t.dispose()
    expect(t.status().kind).toBe('exited')
    const before = t.read({ count: 50 }).text
    t.write('echo should-not-run\n')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(t.read({ count: 50 }).text).toBe(before)
  })
})
