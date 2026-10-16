/**
 * `!` shell 模式（spec/tui.md 刀21）：判定 / 文案 / **接线次序**三件全在这一层量。
 *
 * 真执行那一半（走 core 同一条 dispatch、且**不落事件**）在 `tui.ts`，由 `tui-interactive-e2e.test.ts`
 * 的真 pty 用例盯着（那条用例同时盯「mock 一个请求都没收到」「会话日志里没有这条命令的痕」）。
 * 这里不碰真 bash：装配方用假 `跑` 注入，于是「先落哪一条、busy 收没收、回执在收尾之后」都能断言。
 */
import { describe, expect, it } from 'vitest'
import { emptyTui, type TuiModel } from '../src/tui/screen.ts'
import { SHELL_PREFIX, SHELL_USAGE, shellActions, 回执文案, 取Shell命令, 是Shell输入, type ShellHost } from '../src/tui/shell-mode.ts'

/** 假装配方：一个可变模型 + 一次可放行的「跑」（好把「跑之前 / 跑之后」两段分开断言）。 */
function 造壳(选项: { ok?: boolean; 耗时毫秒?: number } = {}): {
  提交: (原文: string) => void
  模型: () => TuiModel
  跑过的命令: string[]
  卡片事件: string[]
  放行: () => void
  让它炸: (错误: Error) => void
} {
  let 模型 = emptyTui()
  const 跑过的命令: string[] = []
  const 卡片事件: string[] = []
  let 放行!: () => void
  let 让它炸!: (错误: Error) => void
  const 等 = new Promise<void>((res, rej) => { 放行 = res; 让它炸 = rej })
  const 跑: ShellHost['跑'] = async (命令, onToolCall, onToolResult) => {
    跑过的命令.push(命令)
    onToolCall({ toolCallId: 'c1', toolName: 'bash', summary: 命令 })
    卡片事件.push('开始')
    onToolResult({ toolCallId: 'c1', toolName: 'bash', ok: 选项.ok ?? true, preview: 'hi' })
    卡片事件.push('结果')
    await 等
    return { ok: 选项.ok ?? true, 耗时毫秒: 选项.耗时毫秒 ?? 400 }
  }
  const shell = shellActions({
    落: (step) => { 模型 = step(模型) },
    跑,
  })
  return { 提交: shell.提交, 模型: () => 模型, 跑过的命令, 卡片事件, 放行, 让它炸 }
}

/** 让已排队的 `.then` 跑完（微任务即可——假 `跑` 只 await 一个已 resolve 的 promise）。 */
const 让微任务跑完 = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve() }

describe('`!` 判定与取词（刀21）', () => {
  it('`!` 开头就走 shell（只认第一个字符）', () => {
    expect(是Shell输入('!git status')).toBe(true)
    expect(是Shell输入(' !ls')).toBe(false) // 前导空白不是 `!` 开头（编辑器里那是一个普通空格）
    expect(是Shell输入('/help')).toBe(false)
    expect(是Shell输入('echo hi')).toBe(false)
    expect(SHELL_PREFIX).toBe('!')
  })

  it('取命令：剥**一个** `!` 并去首尾空白——`!!cmd` 的第二个 `!` 是命令自己的字符', () => {
    expect(取Shell命令('!git status')).toBe('git status')
    expect(取Shell命令('!  ls -la  ')).toBe('ls -la')
    expect(取Shell命令('!!echo hi')).toBe('!echo hi') // shell 的 `!` 展开由 shell 自己解释
    expect(取Shell命令('!')).toBe('')
  })

  it('用法提示把「不进模型 / 不进日志」写出来（只敲 `!` 时唯一的出口）', () => {
    expect(SHELL_USAGE).toContain('`!<命令>`')
    expect(SHELL_USAGE).toContain('不进对话')
    expect(SHELL_USAGE).toContain('不进会话日志')
  })
})

describe('回执文案（刀21）：必须把「模型看不到」说出来', () => {
  it('成功：结果 + 耗时 + 「不进会话日志 / 模型看不到」+ 出路', () => {
    const 文 = 回执文案({ ok: true, 耗时毫秒: 400 })
    expect(文).toContain('跑完了（0.4s）')
    expect(文).toContain('不进会话日志')
    expect(文).toContain('模型看不到')
    expect(文, '要说清怎么让它参与').toContain('贴给它')
  })

  it('失败：**不**说「跑完了」；被拒 / 非零码 / 被杀都指向卡片正文（不在这层编一份副本）', () => {
    const 文 = 回执文案({ ok: false, 耗时毫秒: 2500 })
    expect(文).toContain('没跑成（2.5s）')
    expect(文).not.toContain('跑完了')
    expect(文).toContain('在上面那张卡片里')
    expect(文).toContain('模型看不到')
  })
})

describe('接线次序（刀21）：落屏的顺序本身就是契约', () => {
  it('空命令：只落一条用法提示，**不跑任何东西**', async () => {
    const 壳 = 造壳()
    壳.提交('!')
    await 让微任务跑完()
    expect(壳.跑过的命令).toEqual([])
    expect(壳.模型().busy).toBe(false) // 没立起来过（也就不需要收）
    expect(壳.模型().entries.map((e) => e.role)).toEqual(['system'])
    expect(壳.模型().entries[0]?.text).toBe(SHELL_USAGE)
  })

  it('★ 成功一条：用户行（带 `!` 前缀）→ 卡片 → 收 busy → 回执（回执**最后**且 busy 已收）', async () => {
    const 壳 = 造壳({ ok: true, 耗时毫秒: 400 })
    壳.提交('!echo hi')

    // 跑之前：先落用户那一行，busy 同时立起来（此刻输入区该锁着）
    expect(壳.跑过的命令).toEqual(['echo hi'])
    expect(壳.模型().busy).toBe(true)
    expect(壳.模型().entries.map((e) => e.role)).toEqual(['user', 'tool'])
    expect(壳.模型().entries[0]?.text, '屏上留下用户到底敲了什么（含前缀）').toBe('!echo hi')
    expect(壳.模型().entries[1]?.toolStatus).toBe('ok')
    expect(壳.卡片事件).toEqual(['开始', '结果'])

    // 放行之后：收 busy 再落回执（空正文 ⇒ assistant 不落空条目）
    壳.放行()
    await 让微任务跑完()
    expect(壳.模型().busy).toBe(false)
    expect(壳.模型().entries.map((e) => e.role)).toEqual(['user', 'tool', 'system'])
    expect(壳.模型().entries[2]?.text).toBe(回执文案({ ok: true, 耗时毫秒: 400 }))
  })

  it('★ 失败一条：卡片是 ✗，回执说「没跑成」——两者都在，且不与成功混用同一句话', async () => {
    const 壳 = 造壳({ ok: false, 耗时毫秒: 2500 })
    壳.提交('!not-a-command')
    壳.放行()
    await 让微任务跑完()
    expect(壳.模型().entries.map((e) => e.role)).toEqual(['user', 'tool', 'system'])
    expect(壳.模型().entries[1]?.toolStatus).toBe('fail')
    expect(壳.模型().entries[2]?.text).toBe(回执文案({ ok: false, 耗时毫秒: 2500 }))
    expect(壳.模型().busy).toBe(false)
  })

  it('★ 跑不起来（装配方抛）：也要**收回输入区**并如实报——卡在 busy 上比报错更难查', async () => {
    const 壳 = 造壳()
    壳.提交('!echo hi')
    expect(壳.模型().busy).toBe(true)
    壳.让它炸(new Error('装配炸了'))
    await 让微任务跑完()
    expect(壳.模型().busy).toBe(false)
    expect(壳.模型().entries[2]?.text).toBe('本机命令起不来：装配炸了')
  })
})
