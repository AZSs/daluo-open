import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CONTROLLED_PROMPT,
  PROMPT_MARKER_PREFIX,
} from '../src/sanitize.ts'
import { loadPty } from '../src/pty.ts'
import { rcContent } from '../src/rc.ts'
import {
  TERMINAL_DEFAULTS,
  TerminalSendBusyError,
  TerminalSession,
  controlledTerminalEnv,
  terminalLaunchSpec,
  trimRawSnapshot,
} from '../src/session.ts'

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
  it('★ 启动规格 = 管道直连 shell，**不借 PTY**（实测：macOS script 在管道下起不来）', () => {
    // 实测（2026-09-18）：/usr/bin/script 在 stdio:pipe 下立刻退出 ——
    //   script: tcgetattr/ioctl: Operation not supported on socket
    // 而 shell 直连管道时：命令输出、提示符（stderr）、提示符标记（ESC ] 133;D;）一个不少。
    const spec = terminalLaunchSpec({ shell: '/bin/bash', shellArgs: ['--rcfile', '/tmp/rc', '--noprofile', '-i'] })
    expect(spec.command).toBe('/bin/bash')
    expect(spec.args).toEqual(['--rcfile', '/tmp/rc', '--noprofile', '-i'])
    expect(spec.pty, '明知可以借 PTY 而选择不借：行式契约不要 TUI（真 PTY 要原生依赖）').toBe(false)
    expect(Object.keys(spec).sort()).toEqual(['args', 'command', 'pty'])
  })

  it('★ 真 PTY：会话在 PTY 上跑（isatty=yes、真行列、job control 是真的）；rc 里不再要那两套 hack', async () => {
    const pty = loadPty()
    if (pty === null) return // 没装 node-pty（CI 干净容器）：这条跳过，管道档另有用例
    // Windows 的 ConPTY 需要附着控制台：无 TTY 的作业里 spawn 会让它的 console-list 助手
    // `AttachConsole failed` 崩掉并拖死 worker（POSIX 不看这条）。
    if (process.platform === 'win32' && process.stdout.isTTY !== true) return
    const t = await session({ shell: '/bin/zsh', env: { SHELL: '/bin/zsh' }, cols: 100, rows: 24 })
    try {
      expect(t.usesPty, '真 PTY 起来了').toBe(true)
      // 用 `stty size`（ioctl 的权威读数）而不是 `tput cols`（走 terminfo，TERM 不同会不一样）。
      // **等输出真的到**：PTY 上「回显」是行规程立刻给的、命令输出稍后才来，而这份配置 idleSilenceMs
      // 只有 300ms ⇒ 只看一次 send 的落定会读到「只有回显、还没输出」那一瞬（真跑 3 次红 1 次，抓到过）。
      // 末尾加一句哨兵：等**它**出现就说明前面的都跑完了（比直接等 '24 100' 稳——负载高时起 shell + 读 rc
      // 可能好几秒）。**哨兵要拆开写**（`尺寸"完"`）：整行会被 PTY 回显，回显里若已含哨兵，
      // 等待会**在命令跑之前**立刻返回（判据骗自己——第一版就是这么写的，全量跑时红得莫名其妙）。
      t.write('[[ -t 1 ]] && echo isatty=yes || echo isatty=no; stty size; echo 尺寸"完"\n')
      await waitFor(() => t.read({ count: 200 }).text.includes('尺寸完'), 20_000)
      const 屏 = t.read({ count: 200 }).text
      expect(屏, '**isatty 类程序自己上色/开交互**的前提就是这一条').toContain('isatty=yes')
      expect(屏, `行列是真的（PTY 协商：rows cols）；实际：${JSON.stringify(屏.slice(-160))}`).toContain('24 100')
    } finally {
      await t.dispose()
    }
    // rc：PTY 档**不合并两条流、不关 job control**（真 tty 本来就对）；管道档两件都要
    const ptyRc = rcContent({ dialect: 'bash', home: '/h', pty: true })
    expect(ptyRc, 'PTY 只有一条流').not.toContain('exec 2>&1')
    expect(ptyRc, 'PTY 上 job control 要留着（Ctrl-C 打前台作业、fg/bg 可用）').not.toContain('set +m')
    const pipeRc = rcContent({ dialect: 'bash', home: '/h' })
    expect(pipeRc).toContain('exec 2>&1')
    expect(pipeRc).toContain('set +m')
    expect(rcContent({ dialect: 'zsh', home: '/h', pty: true }), 'zsh 同理').not.toContain('unsetopt monitor')
  })

  it('★ loadPty 不抛：没有 node-pty 就是 null（降级到管道，能力如实少三项）', () => {
    // 这一层是**可选依赖**的接缝：装了用真 PTY，没装/平台没预编译/被脚本审批拦掉 —— 都只值一个 null。
    expect(() => loadPty()).not.toThrow()
    const loaded = loadPty()
    if (loaded !== null) expect(typeof loaded.spawn).toBe('function')
  })

  it('★ rc 拼装：**先 source 他自己的 rc**，再挂就绪标记，最后合并两条流（一条命令都不注入）', () => {
    const bash = rcContent({ dialect: 'bash', home: '/tmp/home' })
    expect(bash).toContain(`. "${join('/tmp/home', '.bashrc')}"`)
    expect(bash).toContain('PROMPT_COMMAND="set +m; printf')
    expect(bash, '关 job control 要**每轮都做一次**（只在 rc 里关不够：交互式 shell 会把 monitor 弄回来，'
      + '前台命令就自己开进程组、组信号打不到它——实测 sleep 照样跑满 30s）').toContain('set +m')
    expect(bash.trimEnd().endsWith('exec 2>&1'), '两条流并成一条（真终端就只有一条）').toBe(true)
    const zsh = rcContent({ dialect: 'zsh', home: '/tmp/home' })
    expect(zsh, 'zsh 那条同理，钩子函数里也要关').toContain('unsetopt monitor 2>/dev/null; printf')
    expect(zsh).toContain(`. "${join('/tmp/home', '.zshrc')}"`)
    expect(zsh).toContain('precmd_functions+=(__daluo_mark)')
    expect(zsh, 'zsh 那套“输出结尾标记”要关掉').toContain('unsetopt prompt_sp prompt_cr')
    expect(zsh).toContain('unsetopt monitor')
    // 不许再出现我们自己设的提示符（要的就是他自己的那一个）
    expect(bash + zsh, '不许覆盖 PS1').not.toContain('PS1=')
  })

  it('★ #137 原始快照按 UTF-8 字节裁剪：不超限、不从代理对中间切', () => {
    const text = '😀aé漢'
    for (let max = 0; max <= 20; max += 1) {
      const tail = trimRawSnapshot(text, max)
      expect(Buffer.byteLength(tail, 'utf8'), `max=${max}`).toBeLessThanOrEqual(max)
      expect(tail.isWellFormed(), `max=${max} 不能切出半个代理对`).toBe(true)
      expect(text.endsWith(tail), `max=${max} 必须是原文本的尾部`).toBe(true)
    }
    // 恰好等于上限：不许因为 `<`/`<=` 写反而把合法整串裁短。
    expect(trimRawSnapshot('ab\ncd', 5)).toBe('ab\ncd')
    // 超限且能从换行后起留：这是既有展示口径，不能被改成从半个转义/行中间起。
    expect(trimRawSnapshot('ab\ncd', 4)).toBe('cd')
    // 非整数上限向下取整（4.9 ⇒ 4 字节，只能留下 ASCII 的 a）。
    expect(trimRawSnapshot('😀a', 4.9)).toBe('a')
    // 未超限的 ill-formed 输入也必须修成 well-formed，不能把孤立代理漏进快照。
    expect(trimRawSnapshot('a\uD800b', 100).isWellFormed()).toBe(true)
    // NaN 是坏配置，不能让它绕过预算返回全文；Infinity 则合理表示不限。
    expect(trimRawSnapshot('😀', Number.NaN)).toBe('')
    expect(trimRawSnapshot('😀', Number.POSITIVE_INFINITY)).toBe('😀')
  })

  it('★ 受控环境：不再设 PS1/PROMPT_COMMAND/TERM（那是 rc 与宿主的事）', () => {
    const env = controlledTerminalEnv({ base: { HOME: '/tmp/home', PATH: '/usr/bin', TERM: 'xterm-256color', EMPTY: undefined }, rows: 40, cols: 160, extra: { DALUO_X: '1' } })
    expect(env.PS1, '不再替用户设提示符').toBeUndefined()
    expect(env.PROMPT_COMMAND, '标记走 rc，不走环境').toBeUndefined()
    expect(env.TERM, 'TERM 由宿主透传（在 rc.ts 里），这里不动它').toBe('xterm-256color')
    expect(env.HOME).toBe('/tmp/home')
    expect(env.EMPTY, 'undefined 的环境变量不塞进去').toBeUndefined()
    expect(env.DALUO_X, '额外变量最后覆盖').toBe('1')
    expect(env.COLUMNS).toBe('160')
    expect(env.LINES).toBe('40')
  })

})

describe.skipIf(!POSIX)('终端会话（真进程 + 管道直连 shell）', () => {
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
        expect(t.motd, '不许出现 macOS 的弃用提示').not.toContain('default interactive shell')
        const lines = t.motd.split('\n').filter((l) => l.trim() !== '')
        expect(lines.length, '首屏就是一行（他自己的提示符）').toBe(1)
        // **提示符是他的**（真 bash 缺省就是 bash-3.2$；装了 oh-my-zsh 的 zsh 就是 ➜ 那一套）
        // ——不再断言具体文案，只断言「一行、不重复、不夹我们的私有提示符」
        expect(t.motd, '不许再出现我们自己设的那个提示符').not.toContain('daluo>')
      } finally {
        await t.dispose()
      }
    }
  })

  it('★ 首屏不被「空闲档」提前结掉：shell 起得比 idleSilenceMs 慢时，motd 仍是他的提示符（不是空串）', async () => {
    // 根因（2026-09-21，全量并发跑时红过一次；单跑却绿）：
    // `create()` 的就绪判定里，「输出停了」（inferred_idle）这一档在**本次等待内一个字节都还没来过**
    // 时也会触发——而安静在「还没起来」和「跑完了」之间分不出来。shell 冷启动/加载 rc 慢于
    // idleSilenceMs（并发机器、oh-my-zsh、nvm…）就被判成「就绪」⇒ motd 是空串 ⇒ **面板首屏一片空白**。
    // 这条用例把「启动慢」做成确定的：造一个睡够了再 exec 真 bash 的 shell（参数原样转发，rc 照挂）。
    const dir = await mkdtemp(join(tmpdir(), 'daluo-slow-shell-'))
    const slowShell = join(dir, 'slow-bash')
    await writeFile(slowShell, '#!/bin/bash\nsleep 0.8\nexec /bin/bash "$@"\n', 'utf8')
    await chmod(slowShell, 0o755)
    const t = await session({ shell: slowShell, idleSilenceMs: 300, timeoutMs: 8_000 })
    try {
      const lines = t.motd.split('\n').filter((l) => l.trim() !== '')
      expect(
        lines.length,
        `启动慢（0.8s > idleSilenceMs 300ms）也要等到他的提示符，不能拿空白当就绪；实际 motd=${JSON.stringify(t.motd)}`,
      ).toBe(1)
    } finally {
      await t.dispose()
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ #139 并发 send：第二次立即拒，第一条正常落定，且第二条命令从未执行', async () => {
    const t = await session()
    try {
      const 甲 = t.send('sleep 0.15; echo A', { timeoutMs: 2_000 })
      const 起 = Date.now()
      expect(() => t.send('echo B', { timeoutMs: 2_000 })).toThrow(TerminalSendBusyError)
      expect(Date.now() - 起, '并发门要立即拒，不能等第一条').toBeLessThan(100)

      const 结果甲 = await 甲.done
      expect(结果甲.waitReason, '第一条不能被覆盖成 timeout').toBe('stdin_read')
      expect(结果甲.viewport).toContain('A')
      expect(结果甲.viewport, '第二条命令根本不该写到 stdin').not.toContain('B')

      // 第一条落定后 active 已释放：下一条 send 照常可用
      const 丙 = t.send('echo C', { timeoutMs: 2_000 })
      const 结果丙 = await 丙.done
      expect(结果丙.viewport).toContain('C')
    } finally {
      await t.dispose()
    }
  })

  it('★ #139 上一条超时命令的迟到哨兵不得结算下一条 send（token 归属）', async () => {
    const t = await session()
    try {
      const 甲 = t.send('sleep 0.4; echo A', { timeoutMs: 100 })
      expect((await 甲.done).waitReason, '甲应超时').toBe('timeout')

      const 丙 = t.send('echo $((100+1))', { timeoutMs: 3_000 })
      const 结果丙 = await 丙.done
      expect(结果丙.waitReason).toBe('stdin_read')
      const 丙输出 = 丙.readOutput().delta
      expect(丙输出, '丙必须真的执行到输出 101，不能被甲迟到哨兵提前结掉').toContain('101')
      expect(丙输出, '甲超时后的尾巴不能串进丙的输出').not.toContain('\nA\n')
    } finally {
      await t.dispose()
    }
  })

  it('★ #139 外部 SIGINT 立即结算在飞 send 为 cancelled，不假 timeout', async () => {
    const t = await session()
    try {
      const op = t.send('sleep 5', { timeoutMs: 1_200 })
      setTimeout(() => t.signal('SIGINT'), 150)
      const 起 = Date.now()
      const 结果 = await op.done
      expect(结果.waitReason).toBe('cancelled')
      expect(Date.now() - 起, '不能等满 1200ms').toBeLessThan(800)
    } finally {
      await t.dispose()
    }
  })

  it('★ #139 旧操作落定后 cancel 返回 false，不得打断新 send', async () => {
    const t = await session()
    try {
      const 旧 = t.send('echo ONE', { timeoutMs: 2_000 })
      await 旧.done
      const 新 = t.send('sleep 0.2; echo TWO', { timeoutMs: 2_000 })
      expect(旧.cancel(), '旧句柄已落定，cancel 必须返回 false').toBe(false)
      const 结果 = await 新.done
      expect(结果.waitReason, '新 send 不能被旧 cancel 打断').toBe('stdin_read')
      expect(结果.viewport).toContain('TWO')
    } finally {
      await t.dispose()
    }
  })

  it('★ dispose 升级 SIGKILL：忽略 HUP/TERM 的 PTY shell 与前台子进程都必须被杀', async () => {
    if (loadPty() === null) return
    const dir = await mkdtemp(join(tmpdir(), 'daluo-pty-dispose-'))
    const childFile = join(dir, 'child.pid')
    const t = await session()
    const shellPid = t.pid()
    let childPid: number | undefined
    try {
      t.write(`(echo $$ > ${JSON.stringify(childFile)}; trap '' HUP TERM; exec sleep 60)\n`)
      await waitFor(() => {
        try {
          childPid = Number(readFileSync(childFile, 'utf8'))
          return Number.isInteger(childPid)
        } catch {
          return false
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(shellPid).toBeTypeOf('number')
      expect(childPid).toBeTypeOf('number')
      await t.dispose()
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(() => process.kill(shellPid!, 0), 'dispose 后 shell 必须不在').toThrow()
      expect(() => process.kill(childPid!, 0), 'dispose 后前台子进程必须不在（不能只杀 shell）').toThrow()
    } finally {
      for (const pid of [shellPid, childPid]) {
        if (typeof pid === 'number') {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            /* 已死 */
          }
        }
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  }, 15_000)

  it('★ #139 命令伪造任意假哨兵 token 也不能提前结本次 send', async () => {
    const t = await session()
    try {
      const 结果 = await t.send("printf '\\033]133;S;fake-token\\007'; echo DONE_$((7*6))", { timeoutMs: 2_000 }).done
      expect(结果.waitReason).toBe('stdin_read')
      expect(结果.viewport).toContain('DONE_42')
    } finally {
      await t.dispose()
    }
  })

  it('★ #139 send 在飞时 waitForPrompt 立即忙，不能清掉 send 的等待', async () => {
    const t = await session()
    try {
      const 甲 = t.send('sleep 0.2; echo A', { timeoutMs: 2_000 })
      expect(() => t.waitForPrompt(2_000)).toThrow(TerminalSendBusyError)
      const 结果甲 = await 甲.done
      expect(结果甲.waitReason, '甲的等待不能被 waitForPrompt 清掉').toBe('stdin_read')
      expect(结果甲.viewport).toContain('A')
    } finally {
      await t.dispose()
    }
  })

  it('★ #139 长静默命令不被 inferred_idle 提前结：sleep 后仍要等到真哨兵与输出', async () => {
    const t = await session({ idleSilenceMs: 100 })
    try {
      const 起 = Date.now()
      const 结果 = await t.send('sleep 0.4; echo OUT_$((6*7))', { timeoutMs: 3_000 }).done
      expect(结果.waitReason, '安静不等于跑完，必须等哨兵').toBe('stdin_read')
      expect(结果.viewport).toContain('OUT_42')
      expect(Date.now() - 起, '不能 100ms 就按 idle 返回').toBeGreaterThan(350)
    } finally {
      await t.dispose()
    }
  })

  it('★ #138/#139 已退出会话 send 立即 session_exit，不空等满 timeout', async () => {
    const t = await session()
    await t.dispose()

    const 起 = Date.now()
    const 结果 = await t.send('echo nope', { timeoutMs: 400 }).done
    expect(结果.waitReason).toBe('session_exit')
    expect(结果.sessionStatus.kind, '结果里要如实说会话已退出').toBe('exited')
    expect(Date.now() - 起, '已退出就立即返回，不能等 400ms/30s').toBeLessThan(100)

    // 不显式给 timeout 时走会话缺省（线上常是 30s）：同样必须立即返回。
    const 默认起 = Date.now()
    const 默认 = await t.send('echo again').done
    expect(默认.waitReason).toBe('session_exit')
    expect(Date.now() - 默认起, '缺省 timeout 也不能被用来“发现已退出”').toBeLessThan(100)

    const 提示 = Date.now()
    expect(await t.waitForPrompt(400)).toBe('session_exit')
    expect(Date.now() - 提示, '已退出时 waitForPrompt 也不能空等').toBeLessThan(100)
  })

  it('★ #139 cancel 立即以 cancelled 落定，不等哨兵/墙钟；随后 waitForPrompt 可恢复', async () => {
    const t = await session()
    try {
      const op = t.send('sleep 5', { timeoutMs: 1_200 })
      setTimeout(() => op.cancel(), 150)
      const 起 = Date.now()
      const 结果 = await op.done
      expect(结果.waitReason, '取消是显式落定，不是假 timeout').toBe('cancelled')
      expect(Date.now() - 起, '必须立即返回，不能等满 timeout').toBeLessThan(800)
      await new Promise((resolve) => setTimeout(resolve, 400))
      const 提示起 = Date.now()
      expect(await t.waitForPrompt(600), '提示符早已打印，后到的 waitForPrompt 也必须认出').toBe('stdin_read')
      expect(Date.now() - 提示起, '不能等满 600ms').toBeLessThan(150)
    } finally {
      await t.dispose()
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

  it('★ #137 真 PTY emoji 输出：rawSnapshot 字节数不超配置上限', async () => {
    const t = await session({ rawSnapshotMaxBytes: 128 })
    try {
      const result = await t.send("printf '😀%.0s' {1..300}").done
      expect(result.waitReason).toBe('stdin_read')
      const snap = t.rawSnapshot()
      expect(Buffer.byteLength(snap, 'utf8'), '快照必须按 UTF-8 字节受限，不是 UTF-16 字符数').toBeLessThanOrEqual(128)
      expect(snap.isWellFormed(), '尾部不能切出损坏字符').toBe(true)
      expect(snap.length, '应保留尾部内容（不是空串）').toBeGreaterThan(0)
    } finally {
      await t.dispose()
    }
  })

  it('★ 原始流（xterm 面板用）：光标寻址原样留着，回滚/模型那侧仍是净化后的', async () => {
    // 面板要的是**终端字节流**：清屏/光标寻址这些序列 xterm.js 要自己解释；而模型/回滚消费的是
    // 净化后的行式文本（spec/web-terminal.md 的「屏幕快照」口径）。两条消费不能互相污染。
    const t = await session()
    try {
      const raw: string[] = []
      const off = t.onRawOutput((data) => raw.push(data))
      // `\033[2J` 清屏是**别的 CSI**（净化器摘掉），`\033[31m` 是 SGR（净化器留着）——正好分辨两条流
      t.write('printf "\\033[2J\\033[31mRAW-RED\\033[0m\\n"\n')
      await waitFor(() => raw.join('').includes('RAW-RED'))
      off()
      const joined = raw.join('')
      expect(joined, '原始流里清屏序列还在').toContain('\u001b[2J')
      expect(joined, '原始流里 SGR 也在').toContain('\u001b[31m')
      expect(joined, '原始流里可见文本不缺').toContain('RAW-RED')
      await waitFor(() => t.read({ count: 100 }).text.includes('RAW-RED'))
      expect(t.read({ count: 100 }).text, '回滚那侧被净化了：不要清屏序列').not.toContain('\u001b[2J')
      // 快照：重连/重开页面时 xterm 要据此把一屏铺回来（不是空屏）
      expect(t.rawSnapshot(), '快照含原始字节（清屏/SGR）').toContain('\u001b[31m')
      expect(t.rawSnapshot(), '快照含可见文本').toContain('RAW-RED')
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
