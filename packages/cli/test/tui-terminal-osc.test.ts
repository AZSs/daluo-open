/**
 * 终端外提示（spec/tui.md 刀20）：标题 / OSC 9;4 进度 / 跑完通知——三样都是**纯字符串构造 + 纯判定**，
 * 全在这一层量（真 pty 那边只留着「写没写出去、什么时候写」那条，见 `tui-interactive-e2e.test.ts`）。
 *
 * 判据的重点有两处：**字节要对**（终端认的是精确序列，多一个分号就换一种语义）与
 * **不许被注入**（会话标题是用户输入，拼进 OSC 就是一条注入路）。
 */
import { describe, expect, it } from 'vitest'
import {
  包装多路复用, 完成提示序列, 通知序列, 通知通道, 标题序列, 标题文案, 该响, 清标题序列, 进度序列, 剥控制符,
  通知阈值毫秒,
} from '../src/tui/terminal-osc.ts'

const ESC = '\u001b'
const BEL = '\u0007'
const ST = `${ESC}\\`

describe('标题：文案与序列（刀20）', () => {
  it('没起名字就是 `daluo`（不摆会话 id——同刀18 表头降噪）', () => {
    expect(标题文案('', false)).toBe('daluo')
    expect(标题文案('', true)).toBe('⏳ daluo')
  })

  it('起过名字就带上名字；忙碌态加前缀（同一份文案给标题与通知抬头）', () => {
    expect(标题文案('修登录', false)).toBe('daluo · 修登录')
    expect(标题文案('修登录', true)).toBe('⏳ daluo · 修登录')
  })

  it('序列字节：OSC 0 设标题、空载荷清标题', () => {
    expect(标题序列('daluo · x')).toBe(`${ESC}]0;daluo · x${BEL}`)
    expect(清标题序列()).toBe(`${ESC}]0;${BEL}`)
  })
})

describe('注入防线：会话标题是用户输入，拼进 OSC 之前必须剥控制符（刀20）', () => {
  it('`剥控制符` 去掉 C0 / DEL / C1（含 ESC 与 BEL 这两个真正能造次的东西）', () => {
    expect(剥控制符(`a${ESC}]0;PWNED${BEL}b\u007f\u009bc`)).toBe('a]0;PWNEDbc')
  })

  it('★ 标题里塞一条 OSC 也逃不出去：整串里只有**我们自己那一个** `ESC ]`，注入的内容只剩可见文字', () => {
    const 恶意 = `${ESC}]0;PWNED${BEL}`
    const 序列 = 标题序列(标题文案(恶意, false))
    expect(序列.match(/\u001b\]/gu)?.length, '只该有我们自己那一个 OSC 开头').toBe(1)
    // 关键是**承不承得住**：`ESC ]0;` 与 BEL 都被剥掉之后，剩下的只是一段普通文字，落在我们这条
    // OSC 的**载荷内部**——它既开不了新的 OSC，也终止不了这一条（这就是「注入」与「难看」的分界）。
    expect(序列).toBe(`${ESC}]0;daluo · ]0;PWNED${BEL}`)
    expect(序列.indexOf(BEL), 'BEL 只该在最后那一个').toBe(序列.length - 1)
  })

  it('通知载荷同样过这一层（标题与正文各一处）', () => {
    const 序列 = 通知序列('iterm2', { 标题: `${ESC}]0;x`, 正文: `正文${BEL}尾巴` })
    expect(序列.match(/\u001b\]/gu)?.length).toBe(1)
    expect(序列).not.toContain(BEL + '尾巴')
  })
})

describe('OSC 9;4 进度（刀20）', () => {
  it('三种形态的字节：运行中=不确定态 3 / 出错=2 / 完成=清除 0', () => {
    expect(进度序列('运行中')).toBe(`${ESC}]9;4;3;${BEL}`)
    expect(进度序列('出错')).toBe(`${ESC}]9;4;2;${BEL}`)
    expect(进度序列('完成')).toBe(`${ESC}]9;4;0;${BEL}`)
  })
})

describe('通知通道探测：只认环境声明，探不到就是 undefined（不拿 BEL 兜底）', () => {
  it('iTerm2（`TERM_PROGRAM` 与 `LC_TERMINAL` 两条都要认）', () => {
    expect(通知通道({ TERM_PROGRAM: 'iTerm.app' })).toBe('iterm2')
    expect(通知通道({ LC_TERMINAL: 'iTerm2' })).toBe('iterm2')
  })

  it('kitty 与 ghostty（含 `TERM` 那条路）', () => {
    expect(通知通道({ TERM_PROGRAM: 'kitty' })).toBe('kitty')
    expect(通知通道({ TERM: 'xterm-kitty' })).toBe('kitty')
    expect(通知通道({ TERM_PROGRAM: 'ghostty' })).toBe('ghostty')
    expect(通知通道({ TERM: 'xterm-ghostty' })).toBe('ghostty')
  })

  it('★ 认不得的终端 → undefined（探不到不是错误，只是这条终端上不响）', () => {
    expect(通知通道({})).toBeUndefined()
    expect(通知通道({ TERM: 'xterm-256color' })).toBeUndefined()
    expect(通知通道({ TERM_PROGRAM: 'Apple_Terminal' })).toBeUndefined()
  })
})

describe('通知序列：按通道各写各的协议（刀20）', () => {
  it('iTerm2：`OSC 9 ;` + 抬头换行正文，BEL 结尾', () => {
    expect(通知序列('iterm2', { 标题: 'daluo', 正文: '跑完了' })).toBe(`${ESC}]9;\n\ndaluo\n跑完了${BEL}`)
  })

  it('kitty：三条（抬头 / 正文 / 显示），**用 ST 结尾而不是 BEL**（kitty 收到 BEL 会响一声）', () => {
    const 序列 = 通知序列('kitty', { 标题: 'daluo', 正文: '跑完了' })
    expect(序列).toContain(`${ESC}]99;i=1:d=0:p=title;daluo${ST}`)
    expect(序列).toContain(`${ESC}]99;i=1:p=body;跑完了${ST}`)
    expect(序列, '最后那条才是「弹出来」').toContain(`${ESC}]99;i=1:d=1:a=focus;${ST}`)
    expect(序列, 'kitty 这条路一个 BEL 都不该有').not.toContain(BEL)
  })

  it('ghostty：`OSC 777 ; notify ; 抬头 ; 正文`', () => {
    expect(通知序列('ghostty', { 标题: 'daluo', 正文: '跑完了' })).toBe(`${ESC}]777;notify;daluo;跑完了${BEL}`)
  })
})

describe('多路复用包装：tmux / screen 会把 OSC 当自己的命令吃掉（刀20）', () => {
  it('tmux：DCS `tmux;` 透传，**内层 ESC 全翻倍**', () => {
    expect(包装多路复用(`A${ESC}B`, { TMUX: '/tmp/tmux-501/default,1,0' })).toBe(`${ESC}Ptmux;A${ESC}${ESC}B${ST}`)
  })

  it('screen：DCS 直接包（**不翻倍**——screen 只认这一种）', () => {
    expect(包装多路复用(`A${ESC}B`, { STY: '1234.pts-0.host' })).toBe(`${ESC}PA${ESC}B${ST}`)
  })

  it('都不在 → 原样', () => {
    expect(包装多路复用(`A${ESC}B`, {})).toBe(`A${ESC}B`)
  })
})

describe('该不该响 + 一轮跑完的提示（刀20）', () => {
  it('阈值：**够久才响**（短回合用户没走开，响一声纯属打扰）', () => {
    expect(通知阈值毫秒).toBe(10_000)
    expect(该响(9_999)).toBe(false)
    expect(该响(10_000)).toBe(true)
  })

  it('四种不响：用户中断 / 没到阈值 / 终端不认得 / （三者之外才响）', () => {
    const 基 = { 耗时毫秒: 30_000, 会话标题: '修登录', 失败: false, env: { TERM_PROGRAM: 'iTerm.app' } }
    expect(完成提示序列({ ...基, 被中断: true }), '他刚按了 Ctrl+C，人就在跟前').toBe('')
    expect(完成提示序列({ ...基, 耗时毫秒: 1_000 }), '短回合').toBe('')
    expect(完成提示序列({ ...基, env: { TERM: 'xterm-256color' } }), '终端不认得').toBe('')
  })

  it('★ 成功与失败各说各的（失败**也要**响：跑挂了正是最该告诉走开的人的那件事）', () => {
    const 基 = { 耗时毫秒: 30_000, 会话标题: '修登录', env: { TERM_PROGRAM: 'iTerm.app' } }
    expect(完成提示序列({ ...基, 失败: false })).toContain('这一轮跑完了（用了 30 秒）')
    expect(完成提示序列({ ...基, 失败: false })).toContain('daluo · 修登录')
    expect(完成提示序列({ ...基, 失败: true })).toContain('这一轮出错了（跑了 30 秒）')
  })

  it('在 tmux 里整段被 DCS 包住（不包就到不了外层终端，等于没响）', () => {
    const 序列 = 完成提示序列({
      耗时毫秒: 30_000, 会话标题: '', 失败: false,
      env: { TERM_PROGRAM: 'iTerm.app', TMUX: '/tmp/tmux-501/default,1,0' },
    })
    expect(序列.startsWith(`${ESC}Ptmux;`)).toBe(true)
    expect(序列.endsWith(ST)).toBe(true)
    // 内层那条 OSC 的 ESC 该是翻倍过的（tmux 的 passthrough 只认这一种转义）
    expect(序列.includes(`${ESC}${ESC}]9;`), '内层那条 OSC 的 ESC 该是翻倍过的').toBe(true)
  })
})
