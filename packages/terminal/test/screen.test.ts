import { describe, expect, it } from 'vitest'

import { TerminalScreen, loadXterm } from '../src/screen.ts'

/** 判据自己拿构造器（产品路径是惰性 import；这里显式取，好断言）。 */
const CTOR = (await loadXterm())!

/**
 * 屏幕模型（spec/web-terminal.md「真 PTY」的第二层）：把 PTY 字节喂进 `@xterm/headless`，读回一屏格子。
 *
 * **为什么需要它**（活体实测）：交互式行编辑器**局部重画**（光标回退 + 只重画改动的那几格），
 * 按行重放只能看到最后那一小段（敲 `git status --short` 显示成 `-short`）；TUI 更是整套光标寻址 +
 * 备用屏 + 全屏重画。判据就按这些真行为钉：光标寻址落对位置、备用屏进得去出得来、SGR 落到格上。
 */

/** 等 xterm 把写入处理完（它的 write 是异步排队的）。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 120))
}

describe('屏幕模型：一屏格子（光标寻址 / 备用屏 / 样式）', () => {
  it('★ 光标寻址落对位置：`ESC[3;5H` 之后的东西在第 3 行第 5 列', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 30, rows: 6 })
    screen.write('\u001b[2J\u001b[3;5Hhello')
    await settle()
    const view = screen.view()
    expect(view.lines.length, '一屏就是 rows 行').toBe(6)
    const 第三行 = view.lines[2]!.map((s) => s.text).join('')
    expect(第三行.slice(0, 4), '前 4 列是空的（光标寻址不是「接着写」）').toBe('    ')
    expect(第三行.slice(4, 9)).toBe('hello')
    expect(`${view.cursorY},${view.cursorX}`, '光标停在 hello 之后').toBe('2,9')
    screen.dispose()
  })

  it('★ 样式落到格上：红字是 error token、亮绿是 success（与 ansi.ts 同一套映射）', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 40, rows: 4 })
    screen.write('\u001b[31mR\u001b[0m\u001b[92mG\u001b[0m')
    await settle()
    const 行 = screen.view().lines[0]!
    const R = 行.flatMap((s) => Array.from(s.text).map((ch) => ({ ch, s }))).find((c) => c.ch === 'R')
    const G = 行.flatMap((s) => Array.from(s.text).map((ch) => ({ ch, s }))).find((c) => c.ch === 'G')
    expect(R?.s.fg).toBe('var(--daluo-alias-state-error-primary)')
    // 亮绿是 (85,255,85)：**dsh 的表只收了 (0,187,0)/(0,255,0)**，所以这一档照它落字面 rgb
    expect(G?.s.fg).toBe('rgb(85, 255, 85)')
    screen.dispose()
  })

  it('★ 备用屏进得去出得来（vim 就是这样全屏接管再还回来）', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 30, rows: 4 })
    screen.write('主屏内容')
    await settle()
    expect(screen.text(), '先有主屏内容').toContain('主屏内容')
    screen.write('\u001b[?1049h\u001b[2J\u001b[1;1H备用屏')
    await settle()
    expect(screen.text(), '进备用屏：主屏内容不再可见').not.toContain('主屏内容')
    expect(screen.text()).toContain('备用屏')
    screen.write('\u001b[?1049l')
    await settle()
    expect(screen.text(), '出备用屏：主屏内容回来了').toContain('主屏内容')
    expect(screen.text()).not.toContain('备用屏')
    screen.dispose()
  })

  it('★ 局部重画（行编辑器的做法）：回车 + 擦行 + 只重画改动的那几格 ⇒ 屏上仍是完整一行', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 40, rows: 4 })
    // zle/readline 的形态：先整行写，然后回行首、只覆盖改过的部分
    screen.write('git status --short')
    await settle()
    screen.write('\r\u001b[9C--stat\u001b[K') // 回到行首、跳到第 9 列、把后面 6 字改成 --stat、擦掉多余
    await settle()
    const 行 = screen.view().lines[0]!.map((s) => s.text).join('').replace(/\s+$/, '')
    // 屏幕模型：**未改动的前缀留在屏上**（`git statu`），只覆盖动过的那几格，擦行把 `--short` 的尾巴去掉。
    // 行式重放则只剩 `--stat` —— 这正是「行编辑重画」必须上屏幕模型的原因（活体验过 zsh 的 zle）。
    expect(行.startsWith('git statu'), `前缀留着：${JSON.stringify(行)}`).toBe(true)
    expect(行).toContain('--stat')
    expect(行, '擦行把旧尾巴去掉').not.toContain('--short')
    screen.dispose()
  })

  it('★ 尺寸：resize 之后 view 的行列跟着变（TUI 程序据此重排）', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 30, rows: 4 })
    screen.resize(80, 10)
    await settle()
    const view = screen.view()
    expect([view.cols, view.rows]).toEqual([80, 10])
    expect(view.lines.length).toBe(10)
    screen.dispose()
  })

  it('★ text()：给模型/`read` 的那份纯文本（末尾空白裁掉，空屏只是空行）', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 20, rows: 3 })
    screen.write('a\u001b[2;1Hb   ')
    await settle()
    const 行 = screen.text().split('\n')
    expect(行[0]).toBe('a')
    expect(行[1], '行尾空白裁掉').toBe('b')
    expect(行.length).toBe(3)
    screen.dispose()
  })

  it('★ allLines()：连 scrollback 一起读（内联 TUI 的历史在可视区**之上**）', async () => {
    const screen = new TerminalScreen(CTOR, { cols: 20, rows: 6, scrollback: 100 })
    // 50 行写进去：只有最后 6 行还在可视区，前 44 行进 scrollback
    screen.write(Array.from({ length: 50 }, (_, i) => `L${String(i + 1)}`).join('\r\n'))
    await settle()
    const 全 = screen.allLines()
    expect(全[0], '第一行从 scrollback 起').toBe('L1')
    expect(全.at(-1), '最后一行是刚写的').toBe('L50')
    expect(全.length, '比一屏多（scrollback + 可视区）').toBeGreaterThan(6)
    // 与 `text()` 的分工：后者只读当前可视区（最后 6 行）
    expect(screen.text(), 'text() 看不到 L1').not.toContain('L1')
    screen.dispose()
  })
})

describe('xterm 加载（惰性 + CJS 互操作）', () => {
  it('★ 惰性加载拿得到构造器（CJS 的 default 那一层也要认）', async () => {
    // 实测两处坑：①只 import 它就会在本进程留活动句柄 ⇒ 必须惰性；②它是 CJS，`await import()` 只保证
    // 给 `default` ⇒ 只看 `mod.Terminal` 会静默拿到 undefined、面板一直显示「管道档」（活体踩到过）。
    const ctor = await loadXterm()
    expect(ctor, '装了 @xterm/headless 就该拿到构造器').not.toBeNull()
    expect(typeof ctor, '拿到的是构造器本体').toBe('function')
  })
})
