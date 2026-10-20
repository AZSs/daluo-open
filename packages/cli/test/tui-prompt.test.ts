/**
 * 提问/确认那一层（`spec/tui.md` 刀58）：**状态机 + 桥**的判据。
 *
 * 为什么这一组必须细：这里每一条规则都直接决定「按一个键会发生什么」，而其中两条是安全性质的
 * ——① 权限确认的**默认焦点在拒绝**（弹出瞬间那一下 Enter 只能是拒绝）；② `Esc` 在权限那一侧
 * **等于拒绝**（fail-closed，不是「再想想」）。这两条错了不会崩，只会静默放行。
 *
 * 面板的外观（颜色、边框）不在这里测——那是 `promptRows` 的文本与宽度，判据断文本与
 * `displayWidth`，不断颜色（同 `tui-layout.test.ts` 的口径）。
 */
import { describe, expect, it } from 'vitest'
import type { Key } from 'ink'

import {
  createPromptBridge, initialPromptState, promptHeight, promptHint, promptKey, promptRows,
  type PendingPrompt, type PromptState,
} from '../src/tui/prompt.ts'
import { displayWidth } from '../src/tui/text-width.ts'
import type { PermissionRequest } from '@daluo/core/internal'

/** 一份「什么都没按」的 key（ink 的 `Key` 字段全是必填，给个全 false 的底再覆盖）。 */
function 键(改: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, ...改,
  } as Key
}

/** 一件权限确认（选项由桥生成：`[允许, 拒绝]`）。 */
function 权限(question = '要执行：echo GUARD-OK\nGuardian 的疑虑：命令只读，但会读 .env 的元数据'): PendingPrompt {
  return {
    id: 1, kind: 'permission', title: 'bash', question, multiSelect: false,
    options: [
      { label: '允许这一次', description: '执行这次调用（仅这次）', id: 'allow-once' },
      { label: '拒绝', description: '不执行，把「用户拒绝」回给模型', id: 'deny' },
    ],
  }
}

/** 一件**三档**权限确认（刀67：请求方给了「本会话总是允许」）。 */
function 三档(): PendingPrompt {
  return {
    id: 3, kind: 'permission', title: 'bash', question: '要执行：npm test', multiSelect: false,
    options: [
      { label: '允许一次', id: 'allow-once' },
      { label: '本会话总是允许', description: '本会话内不再询问这个工具', id: 'allow-session' },
      { label: '拒绝', id: 'deny' },
    ],
  }
}

/** 一件模型提问。 */
function 问(改: Partial<PendingPrompt> = {}): PendingPrompt {
  return {
    id: 2, kind: 'question', title: '', question: '用哪个包管理器？', multiSelect: false,
    options: [{ label: 'pnpm', description: '快、省磁盘' }, { label: 'npm', description: '随处都有' }],
    ...改,
  }
}

/** 按一串键（要么一路不出答复，要么在某一键上出答复）。 */
function 打(p: PendingPrompt, 串: { input?: string; key?: Partial<Key> }[]): { state: PromptState; reply?: unknown } {
  let s = initialPromptState(p)
  for (const k of 串) {
    const r = promptKey(p, s, k.input ?? '', 键(k.key ?? {}))
    s = r.state
    if (r.reply !== undefined) return { state: s, reply: r.reply }
  }
  return { state: s }
}

describe('权限确认（刀58）：默认焦点与取消都必须落在「拒绝」上', () => {
  it('★ 初始焦点在「拒绝」：弹出瞬间那一下 Enter 只能是拒绝（fail-safe）', () => {
    const p = 权限()
    const s = initialPromptState(p)
    expect(s.cursor, '焦点不在拒绝上 ⇒ 一个惯性 Enter 就把命令放行了').toBe(1)
    const { reply } = 打(p, [{ key: { return: true } }])
    expect(reply).toEqual({ kind: 'permission', optionId: 'deny' })
  })

  it('★ Esc / Ctrl+C = 拒绝（fail-closed），不是「关掉再说」', () => {
    for (const k of [{ escape: true }, { ctrl: true }] as Partial<Key>[]) {
      const { reply } = 打(权限(), [{ input: k.ctrl === true ? 'c' : '', key: k }])
      expect(reply, JSON.stringify(k)).toEqual({ kind: 'permission', optionId: 'deny' })
    }
  })

  it('↑ 到「允许」再 Enter ⇒ 放行；数字 1 / 2 与 y / n 是同一套语义（readline 的老习惯）', () => {
    expect(打(权限(), [{ key: { upArrow: true } }, { key: { return: true } }]).reply).toEqual({ kind: 'permission', optionId: 'allow-once' })
    expect(打(权限(), [{ input: '1' }]).reply).toEqual({ kind: 'permission', optionId: 'allow-once' })
    expect(打(权限(), [{ input: '2' }]).reply).toEqual({ kind: 'permission', optionId: 'deny' })
    expect(打(权限(), [{ input: 'y' }]).reply).toEqual({ kind: 'permission', optionId: 'allow-once' })
    expect(打(权限(), [{ input: 'n' }]).reply).toEqual({ kind: 'permission', optionId: 'deny' })
  })

  it('★ 三档（刀67）：初始焦点仍在**拒绝**（末位），而不是第 2 项「本会话总是允许」', () => {
    const p = 三档()
    expect(initialPromptState(p).cursor, '有第三档之后，按位置取第 2 项就是一次误放行').toBe(2)
    expect(打(p, [{ key: { return: true } }]).reply).toEqual({ kind: 'permission', optionId: 'deny' })
  })

  it('★ 三档：`n` 仍是拒绝、`y` 是允许一次——按 **id** 找，不按第 2 项取', () => {
    const p = 三档()
    expect(打(p, [{ input: 'n' }]).reply, '按位置取第 2 项会变成「本会话总是允许」').toEqual({ kind: 'permission', optionId: 'deny' })
    expect(打(p, [{ input: 'y' }]).reply).toEqual({ kind: 'permission', optionId: 'allow-once' })
  })

  it('★ 三档：数字直选把**那个 id** 传出去（`2` = 本会话总是允许）', () => {
    expect(打(三档(), [{ input: '2' }]).reply).toEqual({ kind: 'permission', optionId: 'allow-session' })
    expect(打(三档(), [{ input: '3' }]).reply).toEqual({ kind: 'permission', optionId: 'deny' })
  })

  it('选项没有 id（构造方漏了）⇒ 按**拒绝**收（fail-closed，不猜成放行）', () => {
    const p: PendingPrompt = { id: 9, kind: 'permission', title: 'bash', question: 'q', multiSelect: false, options: [{ label: '?' }] }
    expect(打(p, [{ key: { return: true } }]).reply).toEqual({ kind: 'permission', optionId: 'deny' })
  })

  it('没有「自己回答」那一行（确认只有几个答案）：Tab / 打字都不改游标、也不产生答复', () => {
    const p = 权限()
    const 只打 = 打(p, [{ key: { tab: true } }, { input: 'x' }])
    expect(只打.state.cursor).toBe(1)
    expect(只打.state.text).toBe('')
    expect(只打.reply).toBeUndefined()
  })
})

describe('模型提问（刀58）：单选 / 多选 / 自己回答', () => {
  it('Enter 提交当前项：answer 与 selected 都带上（工具按 selected 回「用户选择：…」）', () => {
    expect(打(问(), [{ key: { return: true } }]).reply)
      .toEqual({ kind: 'question', answer: { answer: 'pnpm', selected: ['pnpm'] } })
    expect(打(问(), [{ key: { downArrow: true } }, { key: { return: true } }]).reply)
      .toEqual({ kind: 'question', answer: { answer: 'npm', selected: ['npm'] } })
  })

  it('↑ 从第一项绕到「自己回答」那一行（游标含它：不另设 editing 布尔，避免两份真相）', () => {
    const s = 打(问(), [{ key: { upArrow: true } }]).state
    expect(s.cursor).toBe(2) // 0/1 是选项，2 是自由行
  })

  it('★ 多选：Space 勾选、再按一次取消；Enter 只提交勾选中的', () => {
    const p = 问({ multiSelect: true })
    const s = 打(p, [
      { input: ' ' }, // 勾 0（pnpm）
      { key: { downArrow: true } }, { input: ' ' }, // 勾 1（npm）
      { input: ' ' }, // 取消 1
    ]).state
    expect(s.checked).toEqual([0])
    expect(打(p, [
      { input: ' ' }, { key: { downArrow: true } }, { input: ' ' },
      { key: { return: true } },
    ]).reply).toEqual({ kind: 'question', answer: { answer: '', selected: ['pnpm', 'npm'] } })
  })

  it('★ 多选一个都没勾时 Enter **不提交**（空回车不该被模型读成「用户什么都没选」）', () => {
    const r = 打(问({ multiSelect: true }), [{ key: { return: true } }])
    expect(r.reply).toBeUndefined()
  })

  it('多选 + 补充文本：两者都交出去（静默丢掉用户打的字是不可接受的）', () => {
    const p = 问({ multiSelect: true })
    const r = 打(p, [
      { input: ' ' }, // 勾 0（pnpm）
      { key: { tab: true } }, // 自由行
      { input: '用' }, { input: ' ' }, { input: 'n' }, { input: 'p' }, { input: 'm' }, { input: ' ' }, { input: '吧' },
      { key: { return: true } },
    ])
    expect(r.reply).toEqual({ kind: 'question', answer: { answer: '用 npm 吧', selected: ['pnpm'] } })
  })

  it('自由回答：Tab 直达、打字、Backspace 删一个字、Enter 提交', () => {
    const p = 问({ options: [] })
    const r = 打(p, [{ input: 'y' }, { input: 'a' }, { input: 'r' }, { input: 'n' }, { key: { backspace: true } }, { key: { return: true } }])
    expect(r.reply).toEqual({ kind: 'question', answer: { answer: 'yar' } })
  })

  it('★ 自由行空文本时 Enter 不提交（不能把一件提问答成「(无回答)」）', () => {
    const r = 打(问({ options: [] }), [{ key: { return: true } }])
    expect(r.reply).toBeUndefined()
  })

  it('在选项行**直接打字** = 去自由行并把这几个字带上（不必先 Tab）', () => {
    const s = 打(问(), [{ input: '用' }, { input: 'b' }]).state
    expect(s.cursor).toBe(2)
    expect(s.text).toBe('用b')
  })

  it('★ computer-use 首次同意走 question：默认第 1 项=本次任务允许，Enter 允许、Esc 拒绝', () => {
    const p = 问({
      question: '允许 Computer Use 在本次任务中观察、截图并输入「Calculator」吗？',
      options: [
        { label: '本次任务允许', description: 'Enter 确认；仅本次任务，可随时撤销' },
        { label: '拒绝', description: 'Esc；不观察、不输入' },
      ],
    })
    expect(initialPromptState(p).cursor, '产品决策：默认落在本次任务允许').toBe(0)
    expect(打(p, [{ key: { return: true } }]).reply).toEqual({
      kind: 'question', answer: { answer: '本次任务允许', selected: ['本次任务允许'] },
    })
    expect(打(p, [{ key: { escape: true } }]).reply).toEqual({ kind: 'question', answer: { answer: '' } })
  })

  it('Esc 取消 = 空回答（工具回 `(无回答)`，不编造一个选项）', () => {
    expect(打(问(), [{ key: { escape: true } }]).reply).toEqual({ kind: 'question', answer: { answer: '' } })
  })
})

describe('提问块的版面（刀58）：行数可预测 + 永不超宽', () => {
  const 宽 = 40

  it('★ 每行的显示宽都 ≤ 可用宽（中文说明按 2 列算；超了就会折行、把版式撑高）', () => {
    for (const p of [权限(), 问(), 问({ multiSelect: true }), 问({ options: [] })]) {
      for (const s of [initialPromptState(p), { ...initialPromptState(p), text: '很长的一段自己回答'.repeat(5) }]) {
        for (const r of promptRows(p, s, 宽, 3)) {
          expect(displayWidth(r.text), `${p.kind}: ${JSON.stringify(r.text)}`).toBeLessThanOrEqual(宽)
        }
      }
    }
  })

  it('正文超出行数上限时**留痕**（末尾 `…`），不是悄悄截断', () => {
    const p = 权限('一行\n二行\n三行\n四行\n五行')
    const 行 = promptRows(p, initialPromptState(p), 宽, 3).filter((r) => r.tone === '正文' && r.text !== '')
    expect(行).toHaveLength(3)
    expect(行[2]!.text.endsWith('…')).toBe(true)
  })

  it('块高 = 内容行 + 2（上下边框）：`height` 算式与渲染用同一个数', () => {
    const p = 问()
    const s = initialPromptState(p)
    expect(promptHeight(p, s, 宽, 3)).toBe(promptRows(p, s, 宽, 3).length + 2)
  })

  it('多选行画出勾选状态；选中行有 `❯`（光标位置看得见）', () => {
    const p = 问({ multiSelect: true })
    const s: PromptState = { ...initialPromptState(p), checked: [1] }
    const 行 = promptRows(p, s, 宽, 3).map((r) => r.text)
    expect(行.some((t) => t.includes('[ ] 1. pnpm'))).toBe(true)
    expect(行.some((t) => t.includes('[x] 2. npm'))).toBe(true)
    expect(行[0], '标题行').toContain('模型在问你')
  })

  it('权限块标题写明是**哪个工具**（不写对象等于让人闭眼按 y）', () => {
    expect(promptRows(权限(), initialPromptState(权限()), 宽, 3)[0]!.text).toContain('bash')
  })
})

describe('状态栏提示（刀58）：按宽收档，但永远留着「怎么退」', () => {
  it('★ 每一档都不超宽，且最窄那档仍写清 Esc 的语义（权限：拒绝）', () => {
    for (const p of [权限(), 问(), 问({ multiSelect: true })]) {
      for (const 宽 of [80, 46, 30, 12]) {
        const 文 = promptHint(p, 宽)
        expect(displayWidth(文), `${p.kind}@${宽}: ${文}`).toBeLessThanOrEqual(宽)
        expect(文, '最窄档丢了「怎么退」').toContain('Esc')
      }
      expect(promptHint(权限(), 80)).toContain('Esc 拒绝')
    }
  })
})

describe('桥（刀58）：队列 + 可用性', () => {
  it('★ FIFO：两件按顺序上屏，settle 只认队首（并发子代理的确认不会互相顶掉）', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const a = 桥.confirm('第一件')
    const b = 桥.confirm('第二件')
    expect(桥.current()?.question).toBe('第一件')
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'allow-once' })
    await expect(a).resolves.toBe(true)
    expect(桥.current()?.question, '第一件答完，第二件才上屏').toBe('第二件')
    // 用**第一件的 id** 去答第二件：必须无效（否则「答错对象」会放行一个没人看过的动作）
    桥.settle(1, { kind: 'permission', optionId: 'allow-once' })
    expect(桥.current()?.question).toBe('第二件')
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'deny' })
    await expect(b).resolves.toBe(false)
    expect(桥.current()).toBeNull()
  })

  it('提问：options 透传（含 description），multiSelect 缺省 false', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const p = 桥.ask({ question: '选一个', options: [{ label: 'a', description: '甲' }, { label: 'b' }] })
    const 件 = 桥.current()!
    expect(件.kind).toBe('question')
    expect(件.options).toEqual([{ label: 'a', description: '甲' }, { label: 'b' }])
    expect(件.multiSelect).toBe(false)
    桥.settle(件.id, { kind: 'question', answer: { answer: 'a', selected: ['a'] } })
    await expect(p).resolves.toEqual({ answer: 'a', selected: ['a'] })
  })

  /**
   * 刀62：这条通道不只给工具调用用（`/danger` 也走它）。缺省那两句说的是「执行这次调用」，
   * 摆在一条开关的确认条上就是答非所问；所以**文案要能按这一次的事换**，而位置语义不能跟着漂。
   */
  it('★ 确认的选项文案可按场景覆盖（位置语义不变：`[0]` 允许 / `[1]` 拒绝）', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const p = 桥.confirm('开启危险模式？', {
      允许: { label: '开启危险模式', description: '本会话内绕过 Guardian 审查' },
      拒绝: { label: '保持现状', description: '不开，审查与档位都不动' },
    })
    const 件 = 桥.current()!
    expect(件.options.map((o) => o.label)).toEqual(['开启危险模式', '保持现状'])
    桥.settle(件.id, { kind: 'permission', optionId: 'allow-once' })
    await expect(p).resolves.toBe(true)

    // 不覆盖 ⇒ 缺省那两句照旧（工具调用那条路的文案一个字都不动）
    const q = 桥.confirm('要执行：echo hi')
    expect(桥.current()!.options.map((o) => o.label)).toEqual(['允许这一次', '拒绝'])
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'deny' })
    await expect(q).resolves.toBe(false)
  })

  /**
   * **结构化权限（刀67）**：选项由**请求方**给出（`PermissionOption[]` + `effect`），桥只负责摆出来 + 回 id，
   * 语义从 `effect` 取（不按 id 字符串猜）。这是「TUI 从布尔确认升到选项表」的那一步——
   * 此前 CLI/TUI 只有 `askUser`，`allow-session` 在 wire 上却永远没有呈现面（`spec/policy.md` 的既有缺口）。
   */
  it('★ askPermission：三档原样摆出，选哪档回哪个 effect（不猜 id 字符串）', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const 请求: PermissionRequest = {
      question: '要执行：npm test', toolName: 'bash', input: {},
      options: [
        { optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } },
        { optionId: 'allow-session', label: '本会话总是允许', effect: { kind: 'allow-session' } },
        { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
      ],
    }
    const p = 桥.askPermission(请求)
    const 件 = 桥.current()!
    expect(件.kind).toBe('permission')
    expect(件.title, '确认条要写明是哪个工具').toBe('bash')
    expect(件.options.map((o) => [o.id, o.label])).toEqual([
      ['allow-once', '允许一次'],
      ['allow-session', '本会话总是允许'],
      ['deny', '拒绝'],
    ])
    桥.settle(件.id, { kind: 'permission', optionId: 'allow-session' })
    await expect(p).resolves.toEqual({ kind: 'allow-session' })
  })

  it('★ askPermission：`modify`（改后批准）不摆出来（TUI 没有编辑输入的位置），其余档不受影响', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const p = 桥.askPermission({
      question: '要执行：npm test', toolName: 'bash', input: {},
      options: [
        { optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } },
        { optionId: 'modify', label: '改后批准', effect: { kind: 'modify' } },
        { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
      ],
    })
    expect(桥.current()!.options.map((o) => o.id)).toEqual(['allow-once', 'deny'])
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'allow-once' })
    await expect(p).resolves.toEqual({ kind: 'allow' })
  })

  /**
   * **「总是允许（写进设置）」（刀67b）**：桥把**选项里预置的那条规则**原样带出去——
   * 壳不推导「该写哪条」（那是 policy 的事实），它只负责把按钮变成一次带 rule 的应答。
   * 落盘与失败处理在 `tui/session.ts` 那一层（它才知道设置文件在哪），见 `session-setup.test.ts`。
   */
  it('★ askPermission：`allow-persist` 摆得出来，且把选项里的 rule **原样**带回去', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const rule = { action: 'allow' as const, tool: 'bash', prefix: 'npm test' }
    const p = 桥.askPermission({
      question: '要执行：npm test', toolName: 'bash', input: {},
      options: [
        { optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } },
        { optionId: 'allow-persist', label: '总是允许（写进设置）', effect: { kind: 'allow-persist', rule } },
        { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
      ],
    })
    expect(桥.current()!.options.map((o) => o.id), '这一档**不**被过滤（与 modify 不同）')
      .toEqual(['allow-once', 'allow-persist', 'deny'])
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'allow-persist' })
    await expect(p).resolves.toEqual({ kind: 'allow-persist', rule })
  })

  it('★ askPermission：认不出的 id / 只剩 `modify` / 不可用 ⇒ 一律 deny（fail-closed）', async () => {
    const 桥 = createPromptBridge({ 可用: true })
    const p = 桥.askPermission({
      question: 'q', toolName: 'bash', input: {},
      options: [{ optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } }, { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } }],
    })
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'allow-session' }) // 请求方没给过这一档
    await expect(p).resolves.toEqual({ kind: 'deny' })

    const 只有改 = createPromptBridge({ 可用: true })
    await expect(只有改.askPermission({ question: 'q', toolName: 'bash', input: {}, options: [{ optionId: 'modify', label: '改后批准', effect: { kind: 'modify' } }] }))
      .resolves.toEqual({ kind: 'deny' })
    expect(只有改.current(), '摆不出一档就不该上屏').toBeNull()

    const 无面板 = createPromptBridge({ 可用: false })
    await expect(无面板.askPermission({ question: 'q', toolName: 'bash', input: {}, options: [{ optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } }] }))
      .resolves.toEqual({ kind: 'deny' })
  })

  it('★ 不可用（headless）：确认恒 false（fail-safe 偏拒）、提问抛（工具变 error，不留悬挂）', async () => {
    const 桥 = createPromptBridge({ 可用: false })
    await expect(桥.confirm('要我批吗')).resolves.toBe(false)
    await expect(桥.ask({ question: '在吗' })).rejects.toThrow(/没有提问通道/u)
    expect(桥.current()).toBeNull()
  })

  it('订阅：入队与 settle 都通知（壳靠这一条重画）', () => {
    const 桥 = createPromptBridge({ 可用: true })
    let n = 0
    const 退订 = 桥.subscribe(() => { n += 1 })
    void 桥.confirm('x').catch(() => undefined)
    expect(n).toBe(1)
    expect(桥.current()).not.toBeNull()
    桥.settle(桥.current()!.id, { kind: 'permission', optionId: 'deny' })
    expect(n).toBe(2)
    退订()
    桥.settle(桥.current()?.id ?? -1, { kind: 'permission', optionId: 'deny' })
    expect(n).toBe(2)
  })
})

/**
 * 「自己回答」那一行**有光标**（刀81）。
 *
 * 为什么这条值得单独立一组：这一格是「屏上正等你开口」时唯一要打字的地方，而在此之前它只能
 * 末尾追加 / 末尾退格（`←→` 什么都不做，`Backspace` 与 `Delete` 同义）。判据要钉三件事：
 * ① 光标真的能移、插入落在光标处（不是「又追加到末尾」）；② 两个删除键在光标处**不同义**；
 * ③ 光标缺省在末尾（老构造点 `{ ...state, text: '…' }` 一个字不改也得是旧行为）。
 */
describe('「自己回答」的光标编辑（刀81）', () => {
  /** 进自由行（`Tab` 从选项切过去）再按一串键；`input` 一律当**普通字符**处理。 */
  const 自由打 = (p: PendingPrompt, 串: { input?: string; key?: Partial<Key> }[]): PromptState =>
    打(p, [{ key: { tab: true } }, ...串]).state

  it('★ 光标能左移，插入落在**光标处**（不是又追加到末尾）', () => {
    const s = 自由打(问(), [{ input: 'abcd' }, { key: { leftArrow: true } }, { key: { leftArrow: true } }, { input: 'X' }])
    expect(s.text, '★ 插到了末尾——那这一刀等于没做').toBe('abXcd')
    expect(s.caret, '插入之后光标跟着往后走一格').toBe(3)
  })

  it('★ Backspace 删光标前、Delete 删光标处（此前两键都删末尾）', () => {
    const 前 = 自由打(问(), [{ input: 'abcd' }, { key: { leftArrow: true } }, { key: { leftArrow: true } }, { key: { backspace: true } }])
    expect(前.text, 'caret=2 ⇒ Backspace 删的是 b').toBe('acd')
    expect(前.caret).toBe(1)
    const 处 = 自由打(问(), [{ input: 'abcd' }, { key: { leftArrow: true } }, { key: { leftArrow: true } }, { key: { delete: true } }])
    expect(处.text, 'caret=2 ⇒ Delete 删的是 c').toBe('abd')
    expect(处.caret, 'Delete 之后光标不动').toBe(2)
  })

  it('行首/行尾与三种删除（Ctrl+A/E/U/K/W）与输入区同义', () => {
    const 底 = [{ input: 'hello world' }]
    expect(自由打(问(), [...底, { key: { ctrl: true }, input: 'a' }, { input: 'X' }]).text).toBe('Xhello world')
    expect(自由打(问(), [...底, { key: { ctrl: true }, input: 'u' }]).text, 'Ctrl+U 删到行首').toBe('')
    expect(自由打(问(), [...底, { key: { ctrl: true }, input: 'a' }, { key: { ctrl: true }, input: 'k' }]).text,
      'Ctrl+K 删到行尾').toBe('')
    const 断词 = 自由打(问(), [...底, { key: { ctrl: true }, input: 'w' }])
    expect(断词.text, 'Ctrl+W 删前一个词').toBe('hello ')
    expect(断词.caret).toBe(6)
  })

  it('边界：行首 Backspace / 行尾 Delete 是空操作（不会把光标挪到界外）', () => {
    const 首 = 自由打(问(), [{ input: 'ab' }, { key: { ctrl: true }, input: 'a' }, { key: { backspace: true } }])
    expect([首.text, 首.caret]).toEqual(['ab', 0])
    const 尾 = 自由打(问(), [{ input: 'ab' }, { key: { delete: true } }])
    expect([尾.text, 尾.caret]).toEqual(['ab', 2])
  })

  it('★ 按**码点**移动：中文与 emoji 不会被劈成半个', () => {
    const s = 自由打(问(), [{ input: '中🙂文' }, { key: { leftArrow: true } }, { key: { leftArrow: true } }, { input: '·' }])
    expect(s.text, '🙂 是一个字，左移两次落在它前面').toBe('中·🙂文')
  })

  it('提交时拿到的是**改过之后**的文本（自由行 Enter）', () => {
    const { reply } = 打(问(), [
      { key: { tab: true } }, { input: 'ab' }, { key: { leftArrow: true } }, { input: 'X' }, { key: { return: true } },
    ])
    expect(reply).toEqual({ kind: 'question', answer: { answer: 'aXb' } })
  })

  it('★ 光标缺省在末尾：老构造点（`{ ...state, text }` 不带 caret）行为逐字不变', () => {
    const p = 问()
    const 旧 = { ...initialPromptState(p), cursor: p.options.length, text: '旧值' }
    expect(旧.caret, '缺省不写').toBeUndefined()
    const 后 = promptKey(p, 旧, 'Z', 键()).state
    expect(后.text, '★ 追加到末尾（不是插到开头）').toBe('旧值Z')
  })

  it('渲染：`▏` 跟着光标走，且长文本整行仍不超宽', () => {
    const p = 问()
    const s: PromptState = { ...initialPromptState(p), cursor: p.options.length, text: 'abcdef', caret: 2 }
    const 行 = promptRows(p, s, 40, 3).find((r) => r.tone === '自由')!
    expect(行.text.indexOf('▏'), '光标在 b 之后').toBe(行.text.indexOf('ab') + 2)
    for (const caret of [0, 3, 6]) {
      const 长: PromptState = { ...s, text: '很长的自己回答'.repeat(8), caret }
      for (const r of promptRows(p, 长, 40, 3)) {
        expect(displayWidth(r.text), `caret=${caret}: ${JSON.stringify(r.text)}`).toBeLessThanOrEqual(40)
      }
    }
  })
})
