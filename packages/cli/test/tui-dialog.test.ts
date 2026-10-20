/**
 * 模态层状态机（spec/tui.md 刀16）：`packages/cli/src/tui/dialog.ts` 的纯函数判据。
 *
 * 这层没有 React、没有会话——所以判据也全是「输入态 → 输出态/输出行」，
 * 不靠起一个 TUI 来验（真闭环那部分在 `tui-interactive-e2e.test.ts` 的刀16 用例里，
 * 判据落到「那一轮请求真打到新模型」这种**外部可观测**的事实上）。
 */
import { describe, expect, it } from 'vitest'

import {
  DIALOG_ROWS, dialogBackspace, dialogCurrent, dialogHint, dialogMove, dialogRows, dialogTop, dialogType,
  matchItems, openDialog, type DialogItem, type DialogState,
} from '../src/tui/dialog.ts'
import { displayWidth } from '../src/tui/text-width.ts'

const 项 = (label: string, describe = ''): DialogItem => ({ label, describe, value: label })

function 造(n: number): DialogItem[] {
  return Array.from({ length: n }, (_, i) => 项(`模型-${String(i).padStart(2, '0')}`))
}

describe('openDialog / matchItems（过滤不猜）', () => {
  it('打开：光标在第一条、过滤为空、候选是原件（不复制成两份事实）', () => {
    const 候选 = 造(3)
    const s = openDialog('select', '选择模型', 候选)
    expect(s).toMatchObject({ kind: 'select', title: '选择模型', note: '', filter: '', cursor: 0 })
    expect(s.all).toBe(候选)
  })

  it('info 形态同样能带 note（只读面板的补充行）', () => {
    expect(openDialog('info', '会话状态', [], '').kind).toBe('info')
  })

  it('过滤：大小写不敏感的子串，且 label 与 describe 都算命中', () => {
    const 候选 = [项('gpt-5.2'), 项('strong-1', '当前'), 项('Moonshot-8K')]
    expect(matchItems(候选, 'GPT')).toHaveLength(1)
    expect(matchItems(候选, 'gpt-5.2')).toHaveLength(1)
    expect(matchItems(候选, '当前').map((i) => i.label)).toEqual(['strong-1']) // describe 也参与
    expect(matchItems(候选, '  ')).toHaveLength(3) // 纯空白 = 没过滤（不是「匹配空白」）
  })

  it('无匹配 ⇒ 空数组（**不**静默退回全表——那会让人分不清「列表变了」与「我打错字了」）', () => {
    expect(matchItems(造(3), 'zzz')).toEqual([])
  })
})

describe('打字 / 退格 / 移光标（都夹得住）', () => {
  const 基 = (): DialogState => openDialog('select', 't', 造(5))

  it('打字：过滤词累加、光标归零（否则会指着一条不相关的行）', () => {
    const s = dialogType(dialogType(基(), '模'), '型-0')
    expect(s.filter).toBe('模型-0')
    expect(s.cursor).toBe(0)
  })

  it('退格：删一个字符；空过滤词时**原样返回**（空操作，模态层不负责删别的东西）', () => {
    expect(dialogBackspace(dialogType(基(), 'a')).filter).toBe('')
    const 空 = 基()
    expect(dialogBackspace(空)).toBe(空)
  })

  it('移光标：夹在 0..n-1（到底就停），落到边界时是空操作', () => {
    let s = dialogMove(基(), 3)
    expect(s.cursor).toBe(3)
    s = dialogMove(s, 99)
    expect(s.cursor).toBe(4) // 5 条 ⇒ 最大下标 4
    expect(dialogMove(s, 1)).toBe(s) // 已经到底：不动（返回同一份状态）
    expect(dialogMove(基(), -1).cursor).toBe(0)
  })

  it('★ 过滤后按**命中集**夹：光标停在旧的远处也不会指着不存在的行', () => {
    const s = dialogMove(基(), 4) // 光标在第 5 条
    const 窄 = dialogType(s, '模型-0') // 命中 5 条（模型-0x）→ 光标归零
    expect(dialogCurrent(窄)?.label).toBe('模型-00')
    expect(dialogMove(dialogMove(窄, 0), 0).cursor).toBe(0)
  })

  it('空命中集：移光标是空操作、当前项是 undefined（不编一个出来）', () => {
    const 空 = dialogType(基(), 'zzz')
    expect(dialogCurrent(空)).toBeUndefined()
    expect(dialogMove(空, 1)).toBe(空)
  })
})

describe('开窗（光标不动窗口就动）', () => {
  const 到 = (n: number, cursor: number): DialogState => ({ ...openDialog('select', 't', 造(n)), cursor })

  it('装得下 ⇒ 窗口从 0 起', () => {
    expect(dialogTop(到(5, 4))).toBe(0)
    expect(dialogTop(到(DIALOG_ROWS, DIALOG_ROWS - 1))).toBe(0)
  })

  it('超出 ⇒ 窗口跟着光标挪，且**永远含着光标**（移出窗外的行不许出现）', () => {
    const s = 到(20, 10)
    const top = dialogTop(s)
    expect(top).toBe(3) // 光标落在窗末行（10 - 8 + 1）
    expect(top).toBeLessThanOrEqual(s.cursor)
    expect(s.cursor).toBeLessThan(top + DIALOG_ROWS)
  })

  it('走到末尾 ⇒ 窗口顶在列表尾部（不越界）', () => {
    expect(dialogTop(到(20, 19))).toBe(20 - DIALOG_ROWS)
    expect(dialogTop(到(3, 2))).toBe(0)
  })

  it('过滤变短后窗口跟着缩（不指向不存在的行）', () => {
    const s: DialogState = { ...到(30, 20), filter: '模型-1' } // 命中 10 条（10..19）
    expect(dialogTop(s)).toBe(Math.min(20 - DIALOG_ROWS + 1, 10 - DIALOG_ROWS))
  })
})

describe('dialogRows（面板长什么样）', () => {
  it('select：标题 + 过滤行 + 窗口内的候选；光标行**恰好一行**被标记', () => {
    const s: DialogState = { ...openDialog('select', '选择模型', 造(20), 'note 行'), cursor: 10 }
    const rows = dialogRows(s)
    expect(rows[0]!.text).toBe('选择模型')
    expect(rows[1]!.text).toBe('note 行')
    expect(rows[2]!.text).toBe('过滤：▏')
    expect(rows.filter((r) => r.selected)).toHaveLength(1)
    expect(rows.find((r) => r.selected)!.text.startsWith('❯ ')).toBe(true)
    // 窗口内只有 8 条候选（其余行是头/尾）
    expect(rows.filter((r) => r.text.includes('模型-'))).toHaveLength(DIALOG_ROWS)
    expect(rows.at(-1)!.text).toBe(`（共 20 项，第 4–11 项）`)
  })

  it('info：**没有过滤行**（改写成「只读面板」）、没有光标标记，也没有计数行（装得下就不报数）', () => {
    const rows = dialogRows(openDialog('info', '会话状态', [项('日志', '/tmp/s.jsonl')]))
    // 说明列宽 = 最长 label（「日志」4 列）+ 1 ⇒ 这条路是 `  日志 <路径>`
    expect(rows.map((r) => r.text)).toEqual(['会话状态', '（只读面板）', '  日志 /tmp/s.jsonl'])
    expect(rows.some((r) => r.selected)).toBe(false)
    expect(rows.some((r) => r.text.includes('❯'))).toBe(false) // 不可采纳就不摆入口
  })

  it('★ 教训候选（intent=lesson）：说明列**折行**不裁——裁掉尾巴正好切掉证据', () => {
    // 真形状：label = `序 cue`，说明 = 该怎么做 + 次数 + 证据。宽 40 下裁的话证据一定没了
    const 说明 = '先 `read_file` 它再 edit——工具拒绝对没读过的文件动手 · 2 次 / 2 会话 · 证据：s-a.jsonl#3 s-b.jsonl#3'
    const rows = dialogRows(openDialog('select', '教训候选', [项('序 要 edit 一个没读过的文件', 说明)], 'note', 'lesson'), 40)
    const 全文 = rows.map((r) => r.text).join('\n')
    expect(全文, '★ 证据被裁掉了（那是唯一能回去核对的信息）').toContain('s-a.jsonl#3')
    expect(全文).toContain('s-b.jsonl#3')
    // 折行仍不超宽（续行留在框里）
    for (const r of rows) expect(displayWidth(r.text)).toBeLessThanOrEqual(40)
    // 但它**可采纳**：光标标记要有，过滤行也不能被换成「（只读面板）」（那样是个假口径）
    expect(rows.some((r) => r.text.startsWith('❯ '))).toBe(true)
    expect(rows.map((r) => r.text)).toContain('过滤：▏')
    expect(全文).not.toContain('（只读面板）')
  })

  it('★ 别的 select 面板仍然**裁**（教训面板那条例外不许外溢）', () => {
    const rows = dialogRows(openDialog('select', '选择模型', [项('模型-a', '说明'.repeat(40))], '', 'model'), 40)
    expect(rows.map((r) => r.text).join('\n')).not.toContain('说明说明说明说明说明说明说明说明说明')
  })

  it('note 为空 ⇒ 不占一行（不画一个空行）', () => {
    expect(dialogRows(openDialog('select', 't', 造(1)))[1]!.text).toContain('过滤：')
  })

  it('无匹配：如实写「（无匹配）」，不画候选也不画计数', () => {
    const rows = dialogRows({ ...openDialog('select', 't', 造(3)), filter: 'zzz' })
    expect(rows.map((r) => r.text)).toEqual(['t', '过滤：zzz▏', '（无匹配）'])
  })

  it('★ 说明列按**显示列**对齐（中文标签用 .length 补空格会歪半格）', () => {
    const rows = dialogRows(openDialog('info', 't', [项('会话', 'abc'), 项('workspace', 'def')]))
    const 起始 = (行: string): number => displayWidth(行.slice(0, 行.indexOf('abc') < 0 ? 行.indexOf('def') : 行.indexOf('abc')))
    expect(起始(rows[2]!.text)).toBe(起始(rows[3]!.text))
  })

  it('★ select：给定的宽度一律不许超（中文/emoji 按列算——超了会挤坏三列对齐）', () => {
    const 长 = [项('🚀很长的中文标签名称' + 'x'.repeat(40), '说明'.repeat(20))]
    for (const 宽 of [8, 20, 40]) {
      for (const r of dialogRows(openDialog('select', '标题'.repeat(20), 长, '备注'.repeat(30)), 宽)) {
        expect(displayWidth(r.text), `宽度 ${宽} 下这行超了：${r.text}`).toBeLessThanOrEqual(宽)
      }
    }
  })

  /**
   * 刀42：只读面板的排版。**不裁**（路径是全部价值）但**也不原样交给 ink**——
   * ink 按盒宽折、续行不补正文缩进，实帧里折出来的续行落到框的最左边，与上面那行完全对不上。
   */
  it('★ info 按宽折行、续行缩进到值列，整条路径一字不差（旧实况：续行回到框左边）', () => {
    const 路径 = '/private/var/folders/t5/8wf84qq16pq1rxfzz07nbj5c0000gn/T/daluo-tui-e2e-x/.daluo/sessions/s-1792120397741.jsonl'
    const rows = dialogRows(openDialog('info', '会话状态', [项('日志', 路径)]), 40)
    // 说明列宽 = 最长 label（「日志」4 列）+ 1 ⇒ 首行是 `  日志 <路径>`，续行缩进到值列（2 + 5）
    const 首 = rows.findIndex((r) => r.text.includes('日志'))
    const 折 = rows.slice(首).filter((r) => !r.text.includes('（'))
    expect(折.length, '40 列装不下 100+ 列的路径 ⇒ 一定折了').toBeGreaterThan(1)
    for (const r of 折) expect(displayWidth(r.text), `宽度 40 下这行超了：${r.text}`).toBeLessThanOrEqual(40)
    for (const r of 折.slice(1)) expect(r.text.startsWith(' '.repeat(2 + 5)), `续行得缩到值列：${JSON.stringify(r.text)}`).toBe(true)
    // 拼回来一字不差（折行只吃断点处的空白，且路径本来没有空白）
    expect(折.map((r) => r.text.trimEnd().replace(/\s+/g, '')).join(''), '整条路径都得在——这正是看这个面板的原因')
      .toBe(`日志${路径}`)
  })

  it('★ info 折行也不许把词切成两半（`sessions/s-….jsonl` 整段下来）', () => {
    const 路径 = '/a/b/.daluo/sessions/s-1792120397741.jsonl'
    const rows = dialogRows(openDialog('info', '会话状态', [项('日志', 路径)]), 30)
    for (const r of rows) expect(displayWidth(r.text)).toBeLessThanOrEqual(30)
    expect(rows.map((r) => r.text).join('').replace(/\s+/g, '')).toContain('jsonl')
  })

  it('★ select 仍**裁**（折行会把三列对齐与一行一项一起毁掉）', () => {
    const 长 = [项('甲', 'x'.repeat(80))]
    const rows = dialogRows(openDialog('select', 't', 长), 40)
    const 候选 = rows.filter((r) => r.text.includes('x'))
    expect(候选, '一行一项，不许折出续行').toHaveLength(1)
  })
})

describe('dialogHint（状态栏让给面板）', () => {
  it('两种形态的提示各说自己的键（只读面板没有「采纳」这回事）', () => {
    expect(dialogHint(openDialog('select', '选择模型', []))).toContain('Enter 采纳')
    const info = dialogHint(openDialog('info', '会话状态', []))
    expect(info).toContain('Esc/Enter 关闭')
    expect(info).not.toContain('采纳')
  })
})

/**
 * ★ 刀46：模态面板那一行提示**按宽收档**，绝不折行。
 *
 * 真帧（46×24，`/status`）：`会话状态 · ↑↓/PgUp/PgDn 翻行 · Esc/Enter ` + 续行 `关闭`——整帧正好吃掉
 * 24 行，**输入区那一行被顶出屏幕**。收档只丢「怎么用」不丢「怎么退」，故每档都以 `Esc` 收尾。
 */
describe('dialogHint 按宽收档（刀46）', () => {
  const 窄 = (kind: 'select' | 'info', 宽: number, title = '会话状态'): string =>
    dialogHint(openDialog(kind, title, []), 宽)

  it('宽裕时全档（键一个不少）', () => {
    const sel = 窄('select', 78, '选择模型')
    expect(sel).toContain('↑↓ 选择')
    expect(sel).toContain('打字过滤')
    expect(sel).toContain('Enter 采纳')
    expect(窄('info', 78)).toContain('↑↓/PgUp/PgDn 翻行')
  })

  it('★ 真帧那两档：42 列（46 终端）下说完整句、退出方式还在', () => {
    const info = 窄('info', 42)
    expect(info, '42 列能装下收窄一档（翻行还留着，两个键并成一个写法）').toBe('会话状态 · PgUp/PgDn 翻行 · Esc 关闭')
    expect(displayWidth(info)).toBeLessThanOrEqual(42)
    const sel = 窄('select', 42, '选择模型')
    expect(displayWidth(sel)).toBeLessThanOrEqual(42)
    expect(sel).toContain('Esc 取消')
    expect(sel, '丢的是「怎么用」里较次的那一段').not.toContain('打字过滤')
  })

  it('★ 宽度不变量：任何宽度都不超宽、且总说得出怎么退出去', () => {
    for (const 宽 of [0, 1, 8, 18, 26, 30, 42, 50, 66, 78, 120]) {
      for (const kind of ['select', 'info'] as const) {
        const 文 = 窄(kind, 宽, '选择模型')
        expect(displayWidth(文), `${kind}@${宽} 超宽了：${文}`).toBeLessThanOrEqual(宽)
        if (宽 >= displayWidth('Esc 取消')) expect(文, `${kind}@${宽} 没写怎么退：${文}`).toMatch(/Esc/)
      }
    }
  })

  it('不给宽 ⇒ 老行为（全档、不裁）', () => {
    expect(dialogHint(openDialog('info', '会话状态', []))).toBe('会话状态 · ↑↓/PgUp/PgDn 翻行 · Esc/Enter 关闭')
  })
})
