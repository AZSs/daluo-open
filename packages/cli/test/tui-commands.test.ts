import { describe, expect, it } from 'vitest'

import {
  commandName, filterCommands, helpLines, isCommandInput, isKnownCommand, KEY_BINDINGS, parseCommand,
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
    let m = pushSystem(emptyTui(), '第一行\n第二行')
    const lines = bodyLines(m)
    expect(lines[0]).toBe('· 第一行') // 刀18 的标记列：`·` 占 1 列 + 空格，正文与所有条目同列
    expect(lines[1]).toBe('  第二行') // 续行缩进到正文列
    m = pushSystem(m, '又一条')
    expect(m.entries).toHaveLength(2)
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
