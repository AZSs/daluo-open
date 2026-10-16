/**
 * 草稿的两件工具（spec/tui.md 刀22）：`Ctrl+G` 外部编辑器 + `Ctrl+S` 暂存。
 *
 * 分三层判（与模块分层一致）：
 * · **纯语义**（`暂存对调` / `采纳编辑` / `切命令` / `解析编辑器` / `归一保存`）——不起进程，直接判文案与状态；
 * · **真往返**（`编辑草稿`）——临时目录 + 真起一个 node 脚本当「编辑器」（**不经 shell、不靠 shebang**：
 *   拿 `process.execPath` 当命令，于是 macOS / Linux / Windows 一个写法）；
 * · **接线**（`draftTools`）——假 `挂起` + 假 `跑编辑器`，判「挂起 → 跑 → 采纳 → 回执」的次序与两种失败。
 *
 * 终端交接本身（退出备用屏 / 关 raw mode / 回来重绘）**不在这里判**：那是 ink `suspendTerminal` 的事，
 * 本仓只在真 pty e2e 里判「交接之后屏还回得来」（`tui-interactive-e2e.test.ts`）。
 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  editorFromText, editorText, emptyEditor, expandPastes, insertPaste, insertText, undo, type EditorState,
} from '../src/tui/editor.ts'
import { 归一保存, 编辑草稿, 切命令, 解析编辑器, type 编辑结局 } from '../src/tui/external-editor.ts'
import { draftTools, 暂存对调, 采纳编辑 } from '../src/tui/draft.ts'

const 目录们: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-draft-test-'))
  目录们.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(目录们.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  目录们.length = 0
})

/** 造一个「编辑器」：一个 node 脚本，正文自己写（`$1` 是草稿文件）。返回值直接当 `EDITOR` 用。 */
async function 造编辑器(正文: string): Promise<string> {
  const d = await 临时目录()
  const 脚本 = join(d, 'ed.mjs')
  await writeFile(脚本, `${正文}\n`, 'utf8')
  return `"${process.execPath}" "${脚本}"`
}

describe('编辑器从哪来（刀22）', () => {
  it('`$VISUAL` 优先于 `$EDITOR`；都没设 ⇒ undefined（**不兜底 vi**）', () => {
    expect(解析编辑器({ VISUAL: 'nvim', EDITOR: 'nano' })).toEqual(['nvim'])
    expect(解析编辑器({ EDITOR: 'nano' })).toEqual(['nano'])
    expect(解析编辑器({})).toBeUndefined()
    expect(解析编辑器({ VISUAL: '   ', EDITOR: '' })).toBeUndefined() // 空白不算设过
  })

  it('命令行按引号切分：带参数（`code --wait`）与带空格的路径都是一条命令行', () => {
    expect(切命令('code --wait')).toEqual(['code', '--wait'])
    expect(切命令('"/Applications/My Editor/nvim" -f')).toEqual(['/Applications/My Editor/nvim', '-f'])
    expect(切命令("vi '-c set nu'")).toEqual(['vi', '-c set nu'])
    expect(切命令('   ')).toEqual([])
    expect(解析编辑器({ EDITOR: '"/tmp/my editor/vi" +1' })).toEqual(['/tmp/my editor/vi', '+1'])
  })
})

describe('保存回来怎么算「改了」（刀22）', () => {
  it('CRLF 归一；编辑器补的那**一个**结尾换行不算改动', () => {
    expect(归一保存('a\r\nb\r\n', 'a\nb')).toBe('a\nb') // 只有换行风格的差异 ⇒ 归一后相等
    expect(归一保存('a\nb\n', 'a\nb')).toBe('a\nb')
    expect(归一保存('a\nb\n\n', 'a\nb')).toBe('a\nb\n') // 用户真加的空行留着（只去掉一个）
    expect(归一保存('a\nb\n', 'a\nb\n')).toBe('a\nb\n') // 草稿本来就有结尾换行 ⇒ 不动
    expect(归一保存('改了\n', '老')).toBe('改了')
  })
})

describe('真往返：把草稿交给一个真进程（刀22）', () => {
  it('★ 编辑器改了文件 ⇒ `edited` 带新文本', async () => {
    const 命令 = await 造编辑器(`import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], '改过的草稿\\n第二个\\n')`)
    expect(await 编辑草稿('原来的', { EDITOR: 命令 })).toEqual({ kind: 'edited', text: '改过的草稿\n第二个' })
  })

  it('文件没动 ⇒ `unchanged`（同一份内容、只换行风格也算没动）', async () => {
    const 不动 = await 造编辑器('// 什么也不做')
    expect(await 编辑草稿('原样', { EDITOR: 不动 })).toEqual({ kind: 'unchanged' })
    const 只补换行 = await 造编辑器(`import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], '原样\\n')`)
    expect(await 编辑草稿('原样', { EDITOR: 只补换行 })).toEqual({ kind: 'unchanged' })
  })

  it('非零退出 = 放弃这次编辑（`vim` 的 `:cq` 语义）⇒ `unchanged`，草稿一个字不动', async () => {
    const 放弃 = await 造编辑器(`import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], '写了一半')\nprocess.exit(3)`)
    expect(await 编辑草稿('原来的', { EDITOR: 放弃 })).toEqual({ kind: 'unchanged' })
  })

  it('编辑器起不来 ⇒ `failed`（说出是哪个命令）；没设编辑器 ⇒ `unavailable`', async () => {
    const 结局 = await 编辑草稿('原来的', { EDITOR: '/nonexistent-editor-xyz' })
    expect(结局.kind).toBe('failed')
    expect(结局.kind === 'failed' && 结局.message).toContain('nonexistent-editor-xyz')
    expect(await 编辑草稿('原来的', {})).toEqual({ kind: 'unavailable' })
  })

  it('临时目录不留痕：跑完成功、跑不成，都不在 /tmp 里攒文件', async () => {
    // 只数**产品那一个前缀**（`daluo-draft-<6 位随机>`）：本测试文件自己的目录叫 `daluo-draft-test-…`，
    // 拿 `startsWith` 数会把它们一起圈进来（本用例第一版就这么错的——前 0 后 1）
    const 数 = async (): Promise<number> =>
      (await readdir(tmpdir())).filter((f) => /^daluo-draft-[A-Za-z0-9]{6}$/.test(f)).length
    const 前 = await 数()
    const 命令 = await 造编辑器(`import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], 'x')`)
    await 编辑草稿('y', { EDITOR: 命令 })
    await 编辑草稿('y', { EDITOR: '/nonexistent-editor-xyz' }) // 起不来那条也要清
    expect(await 数()).toBe(前)
  })
})

describe('暂存：与输入区对调（刀22）', () => {
  it('槽空 ⇒ 收进去，输入区空出来；回执说清「再按一次取回」', () => {
    const r = 暂存对调(undefined, editorFromText('a\nb\nc'))
    expect(editorText(r.编辑 ?? emptyEditor())).toBe('')
    expect(r.槽 !== undefined && editorText(r.槽)).toBe('a\nb\nc')
    expect(r.回执).toContain('已暂存')
    expect(r.回执).toContain('3 行')
    expect(r.回执).toContain('Ctrl+S')
  })

  it('槽里有、输入区空 ⇒ 取回来（槽清空）', () => {
    const r = 暂存对调(editorFromText('存着的'), emptyEditor())
    expect(editorText(r.编辑 ?? emptyEditor())).toBe('存着的')
    expect(r.槽).toBeUndefined()
    expect(r.回执).toContain('取回')
  })

  it('★ 两边都有 ⇒ **对调**（不覆盖：刚写的那条一条也不丢）', () => {
    const r = 暂存对调(editorFromText('槽里的'), editorFromText('刚写的'))
    expect(editorText(r.编辑 ?? emptyEditor())).toBe('槽里的')
    expect(r.槽 !== undefined && editorText(r.槽)).toBe('刚写的')
    expect(r.回执).toContain('对调')
  })

  it('两边都空 ⇒ 什么也不动，只把用法说清楚（不静默）', () => {
    const r = 暂存对调(undefined, editorFromText('   ')) // 只打了空格也算空
    expect(r.编辑).toBeUndefined()
    expect(r.槽).toBeUndefined()
    expect(r.回执).toContain('Ctrl+S')
  })

  it('折叠的粘贴块跟着走（占位符 + 原文一起暂存，回执写明藏着几个块）', () => {
    const 大 = 'y'.repeat(1200)
    const 带块 = insertPaste(emptyEditor(), 大)
    const r = 暂存对调(undefined, 带块)
    expect(r.槽?.pastes.size).toBe(1)
    expect(r.回执).toContain('折叠粘贴块')
    expect(expandPastes(r.槽 ?? emptyEditor())).toBe(大) // 取回来还能展开成原文
  })
})

describe('外部编辑器回来：采纳与回执（刀22）', () => {
  it('改了 ⇒ 采纳新文本，回执点明「Ctrl+Z 回得去」', () => {
    const r = 采纳编辑({ kind: 'edited', text: '新的\n两行' }, '老的')
    expect(r.文本).toBe('新的\n两行')
    expect(r.回执).toContain('2 行')
    expect(r.回执).toContain('Ctrl+Z')
  })

  it('没改 ⇒ 不落编辑，回执照实说', () => {
    expect(采纳编辑({ kind: 'unchanged' }, '老的').文本).toBeUndefined()
    expect(采纳编辑({ kind: 'unchanged' }, '老的').回执).toContain('没改动')
  })

  it('★ 没设编辑器 ⇒ 说「先设一个」而不是装作成功', () => {
    const r = 采纳编辑({ kind: 'unavailable' }, '老的')
    expect(r.文本).toBeUndefined()
    expect(r.回执).toContain('$VISUAL')
    expect(r.回执).toContain('$EDITOR')
  })

  it('起不来 ⇒ 回执带原因且明说草稿没动', () => {
    const r = 采纳编辑({ kind: 'failed', message: 'boom' }, '老的')
    expect(r.文本).toBeUndefined()
    expect(r.回执).toContain('boom')
    expect(r.回执).toContain('草稿没动')
  })
})

/** 假壳：`跑编辑器` / `挂起` 都是记账的假货；`工具()` 每次重建（**照抄 React 每次重渲染都重建一份**）。 */
function 造壳(初始: EditorState, 结局: 编辑结局 = { kind: 'unchanged' }) {
  let 编辑 = 初始
  let 槽: EditorState | undefined
  const 回执: string[] = []
  const 次序: string[] = []
  let 挂起次数 = 0
  let 忙 = false
  const 给编辑器: string[] = []
  const 工具 = (): ReturnType<typeof draftTools> => draftTools({
    当前: () => 编辑,
    落编辑: (s) => { 编辑 = s; 次序.push('落编辑') },
    落回执: (t) => { 回执.push(t); 次序.push('回执') },
    忙: () => 忙,
    挂起: async (f) => { 挂起次数 += 1; 次序.push('挂起'); await f() },
    跑编辑器: async (草稿) => { 给编辑器.push(草稿); return 结局 },
  }, 槽, (s) => { 槽 = s })
  return {
    工具,
    得到编辑: () => 编辑,
    得到槽: () => 槽,
    得到回执: () => 回执,
    得到次序: () => 次序,
    得到给编辑器的: () => 给编辑器,
    挂起次数: () => 挂起次数,
    设忙: (v: boolean) => { 忙 = v },
  }
}

describe('接线：按键 → 挂起 → 采纳 → 回执（刀22）', () => {
  it('`Ctrl+S` 一来一回：**槽不活在闭包里**（每次「重渲染」重建工具也还在）', () => {
    const 壳 = 造壳(editorFromText('草稿一条'))
    expect(壳.工具().按键('s', { ctrl: true, meta: false })).toBe(true)
    expect(editorText(壳.得到编辑())).toBe('')
    expect(editorText(壳.得到槽() ?? emptyEditor())).toBe('草稿一条')
    // 再按一次（工具**重新建**过一份，模拟重渲染）：取回来
    expect(壳.工具().按键('s', { ctrl: true, meta: false })).toBe(true)
    expect(editorText(壳.得到编辑())).toBe('草稿一条')
    expect(壳.得到槽()).toBeUndefined()
    expect(壳.得到次序()).toEqual(['落编辑', '回执', '落编辑', '回执']) // 每次都是「先落编辑、再回执」
  })

  it('键的归属：不带 Ctrl / 带 Meta / 别的字母都不吞', () => {
    const 壳 = 造壳(emptyEditor())
    expect(壳.工具().按键('s', { ctrl: false, meta: false })).toBe(false)
    expect(壳.工具().按键('s', { ctrl: true, meta: true })).toBe(false)
    expect(壳.工具().按键('x', { ctrl: true, meta: false })).toBe(false)
    expect(壳.得到回执()).toEqual([])
  })

  it('★ `Ctrl+G`：先展开折叠块再交给编辑器（编辑器里看到的是正文，不是占位符）', async () => {
    const 大 = 'q'.repeat(1200)
    const 壳 = 造壳(insertPaste(emptyEditor(), 大), { kind: 'unchanged' })
    await 壳.工具().外部编辑()
    expect(壳.挂起次数()).toBe(1)
    expect(壳.得到给编辑器的()[0]).toBe(大)
    expect(壳.得到给编辑器的()[0] ?? '').not.toContain('[粘贴')
    expect(壳.得到次序()).toEqual(['挂起', '回执']) // 没改 ⇒ 不落编辑
  })

  it('★ 改了 ⇒ 采纳 + **撤销回到改之前**；`按键` 那条异步路也真的跑起来了', async () => {
    const 壳 = 造壳(editorFromText('改前'), { kind: 'edited', text: '改后' })
    expect(壳.工具().按键('g', { ctrl: true, meta: false })).toBe(true)
    await new Promise((r) => { setTimeout(r, 0) }) // `按键` 里是 `void` 出去的：给微/宏任务一拍
    expect(壳.挂起次数()).toBe(1)
    expect(editorText(壳.得到编辑())).toBe('改后')
    expect(editorText(undo(壳.得到编辑()))).toBe('改前')
    expect(壳.得到回执().at(-1) ?? '').toContain('Ctrl+Z')
  })

  it('跑着的时候不开编辑器（理由：那一轮会直接往 stdout 写 OSC）——只回一句，不挂起', async () => {
    const 壳 = 造壳(editorFromText('草稿'))
    壳.设忙(true)
    await 壳.工具().外部编辑()
    expect(壳.挂起次数()).toBe(0)
    expect(壳.得到回执()[0] ?? '').toContain('还在跑')
    expect(editorText(壳.得到编辑())).toBe('草稿')
  })

  it('终端交接失败 ⇒ 回执说实话，草稿不动', async () => {
    let 编辑 = editorFromText('草稿')
    const 回执: string[] = []
    const 工具 = draftTools({
      当前: () => 编辑,
      落编辑: (s) => { 编辑 = s },
      落回执: (t) => 回执.push(t),
      忙: () => false,
      挂起: async () => { throw new Error('已经挂起了') },
      跑编辑器: async () => ({ kind: 'edited', text: '不该被采纳' }),
    }, undefined, () => undefined)
    await 工具.外部编辑()
    expect(回执[0] ?? '').toContain('终端交接失败')
    expect(回执[0] ?? '').toContain('已经挂起了')
    expect(editorText(编辑)).toBe('草稿')
  })

  it('注入的真编辑器（`跑编辑器` 缺省那份）在接线里也通：改用真 `编辑草稿` 跑一次往返', async () => {
    const 命令 = await 造编辑器(`import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2], '来自真编辑器')`)
    let 编辑 = editorFromText('草稿')
    const 回执: string[] = []
    const 工具 = draftTools({
      当前: () => 编辑,
      落编辑: (s) => { 编辑 = s },
      落回执: (t) => 回执.push(t),
      忙: () => false,
      挂起: async (f) => { await f() },
      跑编辑器: (草稿) => 编辑草稿(草稿, { EDITOR: 命令 }),
    }, undefined, () => undefined)
    await 工具.外部编辑()
    expect(editorText(编辑)).toBe('来自真编辑器')
    expect(回执[0] ?? '').toContain('改写完了')
  })
})

describe('暂存与外部编辑互不干扰（刀22）', () => {
  it('先暂存、再用编辑器改输入区：槽里那条不受影响，取回来还是它', async () => {
    const 壳 = 造壳(editorFromText('要暂存的'), { kind: 'edited', text: '编辑器写的' })
    壳.工具().按键('s', { ctrl: true, meta: false })
    await 壳.工具().外部编辑() // 此刻输入区是空的，编辑器往里写
    expect(editorText(壳.得到编辑())).toBe('编辑器写的')
    expect(editorText(壳.得到槽() ?? emptyEditor())).toBe('要暂存的')
  })

  it('插入算子与暂存共用同一份不可变性：暂存不改写入参', () => {
    const 当前 = insertText(editorFromText('ab'), 'c')
    const 快照 = editorText(当前)
    暂存对调(undefined, 当前)
    expect(editorText(当前)).toBe(快照)
  })
})
