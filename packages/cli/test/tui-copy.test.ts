/**
 * `/copy`（刀76，`spec/tui.md` 第 76 条）：把会话内容写进系统剪贴板。
 *
 * 现场（2026-10-20 用户实测提出）：TUI 里「复制」只有一条路——**按住 Shift 拖选**（程序自己开了
 * 鼠标上报，见 `mouse.ts`），而 alt screen 没有 scrollback ⇒ 只能复制**当前这一屏**，
 * 长回复里的代码块滚过去就再也拿不到。这一刀给的是「按内容复制」。
 *
 * 这一层判三件事，都是**不碰真剪贴板**就能判的：
 * ① 取哪一段（`copy.ts` 纯函数）：最后一条回复 / 倒数第几条 / 代码块 / 整份转写；
 * ② 喂给谁（`写剪贴板文本` 的注入执行者）：平台命令与参数对不对、失败会不会换下一个；
 * ③ 回执怎么说（`panels.复制`）：成功报「复制了什么 · 几行几字」，失败报原因，参数不认识报用法。
 */
import { describe, expect, it } from 'vitest'

import type { SessionEvent } from '@daluo/core/internal'
import { 代码块们, 助手正文, 解析复制参数, 选复制文本 } from '../src/tui/copy.ts'
import { 写剪贴板文本, 试候选工具, 剪贴板写入候选, 剪贴板路径, osc52序列, OSC52_MAX_BASE64 } from '../src/tui/clipboard.ts'
import { panelActions, type PanelActionDeps } from '../src/tui/panels.ts'

const TS = '2026-10-20T00:00:00.000Z'

/** 造一段会话事件（只要本刀用得上的那几种）。 */
function 事件表(条目: readonly ({ 用户: string } | { 文本: string } | { 思考: string } | { 工具: string })[]): SessionEvent[] {
  return 条目.map((条, i) => {
    const 基 = { sessionId: 's1', seq: i + 1, ts: TS }
    if ('用户' in 条) return { ...基, type: 'message/user', content: 条.用户 } as SessionEvent
    if ('文本' in 条) return { ...基, type: 'message/assistant', content: [{ type: 'text', text: 条.文本 }] } as SessionEvent
    if ('思考' in 条) return { ...基, type: 'message/assistant', content: [{ type: 'reasoning', text: 条.思考 }] } as SessionEvent
    return { ...基, type: 'tool/result', toolCallId: 条.工具, output: { ok: 1 } } as SessionEvent
  })
}

describe('解析复制参数：不认识就报用法，不猜', () => {
  it('缺省 = 最后一条；三个关键字各自成形', () => {
    expect(解析复制参数('')).toEqual({ 范围: 'last' })
    expect(解析复制参数('  ')).toEqual({ 范围: 'last' })
    expect(解析复制参数('code')).toEqual({ 范围: 'code' })
    expect(解析复制参数('all')).toEqual({ 范围: 'all' })
  })

  it('数字 = 倒数第几条（从 1 起）', () => {
    expect(解析复制参数('2')).toEqual({ 范围: 'last', 倒数: 2 })
  })

  it('★ 0 / 非数字 / 负数都报用法（猜错等于复制了别的东西）', () => {
    for (const 坏 of ['0', 'abc', '-1', '1.5', 'CODE']) {
      const r = 解析复制参数(坏)
      expect('error' in r, `${坏} 该被拒`).toBe(true)
      expect('error' in r ? r.error : '', '报错要点名用法').toContain('/copy')
    }
  })
})

describe('助手正文：合并 delta、丢掉过程', () => {
  it('★ 思维链与工具结果不算正文（贴到别处会像两段不同的话粘在一起）', () => {
    const 正文 = 助手正文(事件表([
      { 用户: '你好' },
      { 思考: 'THINK-1\nTHINK-2' },
      { 文本: '答案是 42。' },
      { 工具: 'c1' },
      { 文本: '再补一句。' },
    ]))
    expect(正文).toEqual(['答案是 42。', '再补一句。'])
  })

  it('空格与纯空回复不占位（否则「最后一条」会是一段空白）', () => {
    expect(助手正文(事件表([{ 文本: '  \n ' }]))).toEqual([])
  })
})

describe('代码块们：去围栏、未闭合不算', () => {
  it('带语言标记与不带标记都取得到，多个按出现顺序', () => {
    const md = ['说明', '```ts', 'const a = 1', '```', '中间', '```', 'b = 2', '```'].join('\n')
    expect(代码块们(md)).toEqual(['const a = 1', 'b = 2'])
  })

  it('★ 未闭合的围栏不算（流式截断的形态，给出半段代码比说「没有」更骗人）', () => {
    expect(代码块们('先这样\n```ts\nconst half = ')).toEqual([])
  })

  it('空代码块跳过', () => {
    expect(代码块们('```\n\n```')).toEqual([])
  })
})

describe('选复制文本：四种范围', () => {
  const 事件 = 事件表([
    { 用户: '问 1' },
    { 文本: '第一条回复。' },
    { 用户: '问 2' },
    { 文本: '第二条回复：\n```sh\nnpm run check\n```' },
  ])

  it('★ 缺省复制最后一条**原文**（含围栏——这是 markdown 原文，不是渲染后的样子）', () => {
    const r = 选复制文本(事件, { 范围: 'last' }, () => '不该被调用')
    expect(r.ok && r.text).toBe('第二条回复：\n```sh\nnpm run check\n```')
    expect(r.ok && r.说明, '回执要说清复制了什么、多长').toBe('最后一条回复的正文（4 行 · 30 字）')
  })

  it('倒数第 n 条', () => {
    const r = 选复制文本(事件, { 范围: 'last', 倒数: 2 }, () => '')
    expect(r.ok && r.text).toBe('第一条回复。')
    expect(r.ok && r.说明).toContain('倒数第 2 条回复')
  })

  it('★ 越界如实说有几条（不复制一段空文本把剪贴板清空）', () => {
    const r = 选复制文本(事件, { 范围: 'last', 倒数: 9 }, () => '')
    expect(r).toEqual({ ok: false, error: '本会话只有 2 条助手回复，没有倒数第 9 条' })
  })

  it('一条回复都没有时说清（空会话不该回一句「已复制」）', () => {
    const r = 选复制文本([], { 范围: 'last' }, () => '')
    expect(r.ok).toBe(false)
  })

  it('★ code 只给代码（围栏去掉），并报「几段」', () => {
    const r = 选复制文本(事件, { 范围: 'code' }, () => '')
    expect(r.ok && r.text).toBe('npm run check')
    expect(r.ok && r.说明).toBe('最后一条回复的代码块（1 行 · 13 字）')
  })

  it('code 但那条回复没有代码块 ⇒ 指路 /copy（不静默复制整段）', () => {
    const r = 选复制文本(事件, { 范围: 'code', 倒数: 2 }, () => '')
    expect(r.ok).toBe(false)
    expect(r.ok === false ? r.error : '').toContain('要正文就用 /copy')
  })

  it('all 走装配方的转写（本函数保持纯：不读盘、不读时钟）', () => {
    let 调过 = 0
    const r = 选复制文本(事件, { 范围: 'all' }, () => { 调过 += 1; return '# 会话\n正文' })
    expect(调过).toBe(1)
    expect(r.ok && r.text).toBe('# 会话\n正文')
    expect(r.ok && r.说明).toContain('整份转写')
  })
})

describe('写剪贴板：平台命令、换下一个、如实报错', () => {
  it('★ macOS 走 pbcopy，原文从 stdin 进去（不落临时文件）', async () => {
    const 调用: { cmd: string; args: readonly string[]; 输入: string }[] = []
    // **显式传空 env 与假 writer**：否则在 SSH 里跑测试会被切到 OSC 52（真往 stdout 写序列，且可能与期望冲突）
    const r = await 写剪贴板文本('要复制的原文', 'darwin', async (cmd, args, 输入) => { 调用.push({ cmd, args, 输入 }) }, () => { throw new Error('这条用例不该写终端') }, {})
    expect(r).toEqual({ ok: true, 工具: 'pbcopy' })
    expect(调用).toEqual([{ cmd: 'pbcopy', args: [], 输入: '要复制的原文' }])
  })

  it('Linux 的候选顺序与读那边同族（Wayland 先 wl-copy，X11 先 xclip）', () => {
    const 原 = process.env.WAYLAND_DISPLAY
    try {
      process.env.WAYLAND_DISPLAY = 'wayland-0'
      expect(剪贴板写入候选('linux')!.map(([c]) => c)).toEqual(['wl-copy', 'xclip', 'xsel'])
      delete process.env.WAYLAND_DISPLAY
      expect(剪贴板写入候选('linux')!.map(([c]) => c)).toEqual(['xclip', 'xsel', 'wl-copy'])
    } finally {
      if (原 === undefined) delete process.env.WAYLAND_DISPLAY
      else process.env.WAYLAND_DISPLAY = 原
    }
  })

  it('★ 第一个工具不存在就换下一个（不许「没装 pbcopy 就复制不了」）', async () => {
    const 试过: string[] = []
    const r = await 试候选工具('x', 'linux', async (cmd) => {
      试过.push(cmd)
      if (cmd !== 'xsel') throw new Error(`${cmd}: ENOENT`)
    })
    expect(试过).toEqual(['xclip', 'xsel'])
    expect(r).toEqual({ ok: true, 工具: 'xsel' })
  })

  it('★ 全失败要把「试过谁 + 最后一条错误」带回来（否则用户只知道没成）', async () => {
    const r = await 试候选工具('x', 'linux', async (cmd) => { throw new Error(`${cmd}: ENOENT`) })
    expect(r.ok).toBe(false)
    const 错 = r.ok ? '' : r.error
    expect(错).toContain('xclip / xsel / wl-copy')
    expect(错).toContain('ENOENT')
  })

  it('★ 空文本不动剪贴板（按了复制却把剪贴板清空，比没复制更坏）', async () => {
    let 调过 = 0
    const r = await 写剪贴板文本('', 'darwin', async () => { 调过 += 1 })
    expect(调过).toBe(0)
    expect(r.ok).toBe(false)
  })

  it('没实现的平台如实说（不假装成功）', async () => {
    const r = await 试候选工具('x', 'aix', async () => {})
    expect(r.ok === false ? r.error : '').toContain('还没实现')
  })
})

describe('/copy 接线（panels）：参数 → 装配方 → 回执', () => {
  function 造面板(结果: { ok: true; 回执: string } | { ok: false; error: string }) {
    const 吐字: string[] = []
    const 请求: unknown[] = []
    const 面板 = panelActions({
      pour: (t: string) => 吐字.push(t),
      copyToClipboard: async (r: unknown) => { 请求.push(r); return 结果 },
    } as unknown as PanelActionDeps<{ logFile: string; title: string }>)
    return { 面板, 文字: () => 吐字.join('\n'), 请求 }
  }

  it('成功：把「复制了什么」原样打进消息区', async () => {
    const { 面板, 文字, 请求 } = 造面板({ ok: true, 回执: '已复制最后一条回复的正文（4 行 · 30 字）到剪贴板（pbcopy）' })
    面板.复制('')
    await new Promise((r) => setTimeout(r, 0))
    expect(请求).toEqual([{ 范围: 'last' }])
    expect(文字()).toBe('已复制最后一条回复的正文（4 行 · 30 字）到剪贴板（pbcopy）')
  })

  it('★ 失败带原因（没装工具 / 越界），不糊一句「已复制」', async () => {
    const { 面板, 文字 } = 造面板({ ok: false, error: '写剪贴板失败：pbcopy 都不可用' })
    面板.复制('all')
    await new Promise((r) => setTimeout(r, 0))
    expect(文字()).toBe('没复制成：写剪贴板失败：pbcopy 都不可用')
  })

  it('★ 参数不认识就报用法，且**根本不调装配方**（不猜着复制一段）', () => {
    const { 面板, 文字, 请求 } = 造面板({ ok: true, 回执: '不该走到这里' })
    面板.复制('bogus')
    expect(请求).toEqual([])
    expect(文字()).toContain('用法：/copy')
  })
})

/**
 * **OSC 52 剪贴板路径**（`U-02`，对齐 CC 的 `getClipboardPath` / `setClipboard`）。
 *
 * 为什么需要：`pbcopy` 只在**本机**有意义——SSH 里它要么不存在、要么写到**远端**剪贴板（用户看不到）。
 * OSC 52 由终端解释，于是「服务器上跑大罗、本地粘贴」才成立。
 */
describe('OSC 52（U-02）', () => {
  it('[AC-1] ★ 路径选择：本机 macOS ⇒ native；SSH ⇒ 只走 osc52；其它本地平台 ⇒ 原生优先、osc52 兜底', () => {
    expect(剪贴板路径('darwin', {})).toBe('native')
    expect(剪贴板路径('darwin', { SSH_CONNECTION: '1.2.3.4 5 6.7.8.9 22' })).toBe('osc52')
    expect(剪贴板路径('linux', { SSH_CONNECTION: 'x' })).toBe('osc52')
    // 本地 Linux/Windows：**别把本来能用的原生工具丢掉**（第一轮审查 P1）
    expect(剪贴板路径('linux', {})).toBe('native-然后-osc52')
    expect(剪贴板路径('win32', {})).toBe('native-然后-osc52')
  })

  it('★ 本地 Linux：原生工具成功 ⇒ 不动终端；全失败 ⇒ 回落 OSC 52（并说明终端剪贴板）', async () => {
    const 写过: string[] = []
    const 好 = await 写剪贴板文本('x', 'linux', async () => {}, (s) => 写过.push(s), {})
    expect(好.ok && 好.工具 !== '').toBe(true)
    expect(写过, '原生成功就不该再发 OSC 52').toEqual([])

    const 坏 = await 写剪贴板文本('x', 'linux', async (cmd) => { throw new Error(`${cmd}: ENOENT`) }, (s) => 写过.push(s), {})
    expect(坏.ok).toBe(true)
    expect(坏.ok ? 坏.工具 : '').toContain('OSC 52')
    expect(写过).toHaveLength(1)
  })

  it('★ SSH 里**不**调本机工具（`pbcopy` 会写到远端剪贴板 = 静默写错地方）', async () => {
    let 调过 = 0
    const r = await 写剪贴板文本('x', 'darwin', async () => { 调过 += 1 }, () => {}, { SSH_CONNECTION: '1 2 3 4' })
    expect(r.ok).toBe(true)
    expect(调过).toBe(0)
  })

  it('★ 序列形状：`ESC ] 52 ; c ; <base64> BEL`，内容是 UTF-8 的 base64', () => {
    const 序 = osc52序列('中文 ab')
    expect(序).toBe(`\u001b]52;c;${Buffer.from('中文 ab', 'utf8').toString('base64')}\u0007`)
  })

  it('[AC-2] ★ tmux 里包一层 DCS 直通（**字节相等**，不是「含某子串」）', () => {
    const 裸 = osc52序列('x', false)!
    const 包 = osc52序列('x', true)!
    // 正确形态：`ESC Ptmux;` + 内层 ESC 全部翻倍 + `ESC \\`
    expect(包).toBe(`\u001bPtmux;${裸.replaceAll('\u001b', '\u001b\u001b')}\u001b\\`)
    // 反向断言：不许出现三连 ESC（多写一个 ESC 就会这样，tmux 会把直通截坏）
    expect(包).not.toContain('\u001b\u001b\u001b]52')
  })

  it('★ 超过上限 ⇒ 不生成序列（**不截断**：截断的粘贴比没有更坏）', () => {
    expect(osc52序列('a'.repeat(OSC52_MAX_BASE64))).toBeUndefined()
  })

  it('★ 写入口（SSH）：真的把序列写进终端，且**不调**本机工具', async () => {
    const 写过: string[] = []
    let 调过工具 = 0
    const r = await 写剪贴板文本('hello', 'linux', async () => { 调过工具 += 1 }, (s) => 写过.push(s), { SSH_CONNECTION: '1 2 3 4' })
    expect(r.ok).toBe(true)
    expect(r.ok ? r.工具 : '').toContain('OSC 52')
    expect(写过).toHaveLength(1)
    expect(调过工具, '走了终端就不该再起子进程').toBe(0)
  })

  it('★ 本机 macOS（非 SSH）仍走原生 pbcopy（不动终端）', async () => {
    const 写过: string[] = []
    const r = await 写剪贴板文本('hello', 'darwin', async () => {}, (s) => 写过.push(s), {})
    expect(r).toEqual({ ok: true, 工具: 'pbcopy' })
    expect(写过).toEqual([])
  })
})
