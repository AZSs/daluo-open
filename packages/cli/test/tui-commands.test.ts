import { describe, expect, it } from 'vitest'

import {
  commandName, filterCommands, helpLines, isCommandInput, isKnownCommand, KEY_BINDINGS, lookupCommand, parseCommand,
  SLASH_COMMANDS,
} from '../src/tui/commands.ts'
import { bodyLines, emptyTui, clearMessages, pushSystem, submitUser, 起手提示 } from '../src/tui/screen.ts'

describe('TUI 斜杠命令（commands，spec/tui.md 刀9）', () => {
  it('isCommandInput：`/` 开头且在敲命令名（无空白）才算；进了参数就不是', () => {
    expect(isCommandInput('/')).toBe(true)
    expect(isCommandInput('/cl')).toBe(true)
    expect(isCommandInput('/status')).toBe(true)
    expect(isCommandInput('/status now')).toBe(false) // 已进参数
    expect(isCommandInput('你好 /help')).toBe(false) // 不在行首
    expect(isCommandInput('')).toBe(false)
  })

  it('commandName：取 `/` 后的名字；不是命令输入则 null', () => {
    expect(commandName('/cl')).toBe('cl')
    expect(commandName('/')).toBe('')
    expect(commandName('/cl x')).toBe(null)
    expect(commandName('cl')).toBe(null)
  })

  it('filterCommands：空输入（刚敲下 `/`）给全表', () => {
    expect(filterCommands('/').length).toBe(SLASH_COMMANDS.length)
  })

  it('filterCommands：前缀命中排在「含」命中之前（`/e` 先给 exit，`clear`/`help` 只是含 e）', () => {
    const names = filterCommands('/e').map((c) => c.name)
    expect(names[0]).toBe('exit') // 前缀命中排第一
    expect(names).toContain('clear') // 只是「含 e」的仍在，但排在后面
    expect(names.indexOf('clear')).toBeGreaterThan(names.indexOf('exit'))
    expect(names).toContain('help')
  })

  it('filterCommands：大小写不敏感；无命中给空（不是「全表」——否则会把错字也列出来）', () => {
    expect(filterCommands('/HE').map((c) => c.name)).toEqual(filterCommands('/he').map((c) => c.name))
    expect(filterCommands('/zzz')).toEqual([])
  })

  it('filterCommands：命令表里每条都能被自己的名字前缀命中（表与过滤不脱节）', () => {
    for (const c of SLASH_COMMANDS) {
      expect(filterCommands(`/${c.name}`).map((x) => x.name), `/${c.name} 应命中自己`).toContain(c.name)
    }
  })

  it('parseCommand：拆名与参数；大小写归一；不以 `/` 开头则 null', () => {
    expect(parseCommand('/clear')).toEqual({ name: 'clear', args: '' })
    expect(parseCommand('  /STATUS  ')).toEqual({ name: 'status', args: '' })
    expect(parseCommand('/compact 保留最近的')).toEqual({ name: 'compact', args: '保留最近的' })
    expect(parseCommand('   ')).toBe(null)
    expect(parseCommand('/')).toBe(null) // 只有斜杠不算命令
    expect(parseCommand('你好')).toBe(null)
  })

  it('isKnownCommand：表内为真、表外为假（执行前校验，避免静默交给模型）', () => {
    expect(isKnownCommand('help')).toBe(true)
    expect(isKnownCommand('nope')).toBe(false)
  })

  // 刀51：实机反馈「使用 resume 命令，没有出现之前的 session」——他敲的是 `/r`，
  // 而旧版对 `/r` 只回一句「没有 /r 这条命令」。`/r` 确实指向三条以 r 开头的命令，
  // 这件事必须说出来（歧义点名候选），而唯一前缀（`/res`）应当直接当它就是 `/resume`。
  it('lookupCommand：精确命中优先，其次唯一前缀（`/res` ⇒ resume）', () => {
    expect(lookupCommand('resume')).toEqual({ kind: 'exact', name: 'resume' })
    expect(lookupCommand('RES')).toEqual({ kind: 'prefix', name: 'resume' })
    expect(lookupCommand('cos')).toEqual({ kind: 'prefix', name: 'cost' })
  })

  it('lookupCommand：歧义只点名候选，绝不猜（`/r` 三条、`/re` 三条）', () => {
    expect(lookupCommand('r')).toEqual({ kind: 'ambiguous', candidates: ['rename', 'resume', 'rewind'] })
    // `re` 同样三条前缀命中——把它猜成 resume 会把「想 rename 的人」送去换会话
    expect(lookupCommand('re')).toEqual({ kind: 'ambiguous', candidates: ['rename', 'resume', 'rewind'] })
    expect(lookupCommand('ren')).toEqual({ kind: 'prefix', name: 'rename' })
  })

  it('lookupCommand：表外与空名给 none（执行前仍要能报「没有这条」）', () => {
    expect(lookupCommand('zzz')).toEqual({ kind: 'none' })
    expect(lookupCommand('')).toEqual({ kind: 'none' })
  })

  it('lookupCommand 与命令表不脱节：每条命令的完整名字都必须精确命中（不会被前缀规则抢走）', () => {
    for (const c of SLASH_COMMANDS) {
      expect(lookupCommand(c.name), `/${c.name} 应精确命中`).toEqual({ kind: 'exact', name: c.name })
    }
  })

  it('命令表：名字唯一、都有说明、不带前导斜杠（表本身的自洽性）', () => {
    const names = SLASH_COMMANDS.map((c) => c.name)
    expect(new Set(names).size).toBe(names.length)
    for (const c of SLASH_COMMANDS) {
      expect(c.name).not.toContain('/')
      expect(c.describe.length).toBeGreaterThan(0)
    }
  })

  it('helpLines：命令与键位都在正文里（`/help` 与刀11 面板共用这一份）', () => {
    const text = helpLines().join('\n')
    for (const c of SLASH_COMMANDS) expect(text).toContain(`/${c.name}`)
    for (const k of KEY_BINDINGS) expect(text).toContain(k.keys)
    expect(text).toContain('命令：')
    expect(text).toContain('键位：')
  })
})

describe('TUI 命令的落屏（screen 侧，刀9）', () => {
  it('pushSystem：落一条 system 条目（多行也只首行挂标记、续行缩进）', () => {
    // 在一段**已经说过话**的会话上加（刀78）：空对话时屏上先是首屏卡片，回执接在卡片后面——
    // 那时 `lines[0]` 是卡片而不是条目。这条判的是「条目的标记列与续行缩进」，故给它一个对话态。
    let m = { ...submitUser(emptyTui(), '先问一句'), busy: false }
    m = pushSystem(m, '第一行\n第二行')
    const lines = bodyLines(m).slice(-2)
    expect(lines[0]).toBe('· 第一行') // 刀18 的标记列：`·` 占 1 列 + 空格，正文与所有条目同列
    expect(lines[1]).toBe('  第二行') // 续行缩进到正文列
    m = pushSystem(m, '又一条')
    expect(m.entries).toHaveLength(3)
  })

  it('clearMessages：只清屏上条目（`/clear` 不动会话日志——真相在日志里，不在屏上）', () => {
    // 注意：真按 `/clear` 时**必定不是 busy**（运行中不收输入），所以这里也造空闲态。
    let m = emptyTui()
    m = { ...submitUser(m, '你好'), busy: false }
    m = pushSystem(m, '/clear 之前的东西')
    m = { ...m, streamTail: '半行', follow: false, scrollTop: 7 }
    const cleared = clearMessages(m)
    expect(cleared.entries).toEqual([])
    expect(cleared.streamTail).toBe('')
    expect(cleared.follow).toBe(true) // 清完回吸底
    expect(cleared.scrollTop).toBe(0)
    // 清完就是一个**空会话**（刀27）：屏上摆回起手提示，而不是一片什么都没有的空白
    expect(bodyLines(cleared)).toEqual(起手提示())
  })
})
