import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 加载mods } from '../src/mods/loader.ts'
import { 跑mod } from '../src/mods/sandbox.ts'
import { createModBandStore, MOD_BAND_MAX_LINES } from '../src/mods/store.ts'
import { ModTreeError, MOD_MAX_TEXT, 校验树, 树文本行 } from '../src/mods/tree.ts'

/**
 * **插件 mods**（`X-03`，spec/mods.md）：`node:vm` 沙箱里跑插件模块，它报一棵声明式元素树，
 * 宿主画成输入框上方的**状态带**。
 *
 * 判据钉四件事：①沙箱**真的没有** `process`/`require`，且死循环被 timeout 掐断；②树校验**点名拒绝**
 * （不认识的元素 / 超限额）；③`register` 才算一个 mod，坏的单个不拖垮别人；④状态带进 frame 的
 * 位置与「没 mod 时零回归」。
 */
const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-mods-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 宿主 = (收集: { 树?: unknown } = {}) => ({
  设状态带: (t: unknown): void => { 收集.树 = t },
  失效: (): void => {},
  日志: (): void => {},
})

describe('沙箱（AC-1）', () => {
  it('[AC-1] ★ 没有 `process` / `require` / `Buffer`：碰到就是一句可读错误（不是崩宿主）', () => {
    const r1 = 跑mod('process.exit(1)', 宿主())
    expect(r1.错误, 'process 不该存在').toContain('process is not defined')
    const r2 = 跑mod('require("fs")', 宿主())
    expect(r2.错误).toContain('require')
    const r3 = 跑mod('Buffer.from("x")', 宿主())
    expect(r3.错误).toContain('Buffer')
  })

  it('[AC-1] ★ 死循环被 timeout 掐断（不是把宿主卡死）', () => {
    const 起 = Date.now()
    const r = 跑mod('while (true) {}', 宿主())
    expect(r.错误).toBeTruthy()
    expect(Date.now() - 起, '要在预算附近回来，而不是永远').toBeLessThan(3000)
  })

  it('[AC-1] ★ `register($)` 里也能报树；`$` 的 `ui.设状态带` 收的是**校验过的**树', () => {
    const 收集: { 树?: unknown } = {}
    const r = 跑mod(
      'module.exports.register = function ($) { $.ui.设状态带({ type: "Text", text: "你好" }) }',
      宿主(收集),
    )
    expect(r.注册了).toBe(true)
    expect(r.树).toEqual({ type: 'Text', text: '你好' })
    expect(收集.树).toEqual({ type: 'Text', text: '你好' })
  })
})

describe('树校验（AC-2）', () => {
  it('[AC-2] ★ 不认识的元素 ⇒ **点名拒绝**（不静默忽略）', () => {
    expect(() => 校验树({ type: 'Table', children: [] })).toThrow(/不认识的元素 Table/)
    expect(() => 校验树({ type: 'Table', children: [] })).toThrow(ModTreeError)
  })

  it('[AC-2] ★ 缺 children / 缺 text / 超长文本 各自点名', () => {
    expect(() => 校验树({ type: 'Box' })).toThrow(/Box 缺 children/)
    expect(() => 校验树({ type: 'Text' })).toThrow(/Text 缺 text/)
    expect(() => 校验树({ type: 'Text', text: 'x'.repeat(MOD_MAX_TEXT + 1) })).toThrow(/超过/)
  })

  it('[AC-2] ★ Box row 拼一行 / column 各占一行（一期唯一的布局能力）', () => {
    const row = 校验树({ type: 'Box', flexDirection: 'row', children: [{ type: 'Text', text: 'a' }, { type: 'Text', text: 'b' }] })
    expect(树文本行(row)).toEqual(['ab'])
    const col = 校验树({ type: 'Box', flexDirection: 'column', children: [{ type: 'Text', text: 'a' }, { type: 'Text', text: 'b' }] })
    expect(树文本行(col)).toEqual(['a', 'b'])
  })
})

describe('加载与状态带（AC-3 / AC-4）', () => {
  it('[AC-3] ★ 目录不存在 ⇒ 什么都不做（没有 mod 是常态，不是错误）', () => {
    const r = 加载mods({ dir: join(tmpdir(), 'daluo-mods-not-here-xyz') })
    expect(r.装上).toEqual([])
    expect(r.坏掉).toEqual([])
    expect(r.商店.快照()).toEqual([])
  })

  it('[AC-3] ★ `register` 的才算 mod；纯工具模块不算（不占名额）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.js'), 'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"甲"}) }\n', 'utf8')
    await writeFile(join(dir, 'util.js'), 'module.exports.helper = function () { return 1 }\n', 'utf8')
    const r = 加载mods({ dir })
    expect(r.装上).toEqual(['a.js'])
    expect(r.商店.快照()).toEqual(['甲'])
  })

  it('[AC-3] ★ 单个 mod 坏掉**不拖垮别人**，且坏的那条**留在面上**（`⚠` 行）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'good.js'), 'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"好"}) }\n', 'utf8')
    await writeFile(join(dir, 'bad.js'), 'throw new Error("我坏了")\n', 'utf8')
    const r = 加载mods({ dir })
    expect(r.装上).toEqual(['good.js'])
    expect(r.坏掉.map((b) => b.文件)).toEqual(['bad.js'])
    const 行 = r.商店.快照()
    expect(行).toContain('好')
    expect(行.join('\n')).toContain('⚠ mod bad.js 坏了：我坏了')
  })

  it('[AC-4] ★ 状态带 store：变了一次通知一次；快照引用在不变时**稳定**（Ink 的快照要求）', () => {
    const store = createModBandStore()
    let 通知 = 0
    const 退订 = store.订阅(() => { 通知 += 1 })
    const 空 = store.快照()
    expect(store.快照(), '没变时必须是同一个引用').toBe(空)
    store.设('a.js', { type: 'Text', text: '甲' })
    expect(通知).toBe(1)
    expect(store.快照()).toEqual(['甲'])
    const 甲 = store.快照()
    store.设('a.js', undefined)
    expect(store.快照()).toEqual([])
    expect(store.快照()).not.toBe(甲)
    退订()
    store.设('b.js', { type: 'Text', text: '乙' })
    expect(通知, '退订后不再通知').toBe(2)
  })
})

/** AC-4 的**渲染面**：状态带真的进 frame、且在输入框上方；没有 mod 时**逐字不变**。 */
describe('状态带进 frame（AC-4）', () => {
  it('[AC-4] ★ 有 mod ⇒ 状态带在「输入框上方」；没有 ⇒ 与改动前逐字一致', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const 基 = {
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [], status: 'S', 队列行: null,
      busy: false, 内容宽: 40, 主题: DARK,
    } as never
    const 无 = JSON.stringify(frameView(基))
    const 空带 = JSON.stringify(frameView({ ...(基 as object), modBand: [] } as never))
    expect(空带, '空状态带必须与「没有这个参数」逐字一样').toBe(无)
    const 有 = frameView({ ...(基 as object), modBand: ['mod 说：甲'] } as never)
    expect(JSON.stringify(有)).toContain('mod 说：甲')
  })
})

/** AC-4 位置：状态带必须在**输入框上方**（与 wave 的 AbovePrompt 同位置）。 */
describe('状态带的位置（AC-4）', () => {
  it('[AC-4] ★ 状态带在输入区**之前**（不是之后、不是状态栏里）', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const { createElement: h } = await import('react')
    const { Text } = await import('ink')
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [],
      inputRows: [h(Text, { key: 'i' }, 'INPUT区')],
      status: 'STATUS', 队列行: null, busy: false, 内容宽: 40, 主题: DARK,
      modBand: ['MOD带'],
    } as never)
    const s = JSON.stringify(view)
    const 带位 = s.indexOf('MOD带')
    const 输入位 = s.indexOf('INPUT区')
    expect(带位).toBeGreaterThanOrEqual(0)
    expect(输入位).toBeGreaterThanOrEqual(0)
    expect(带位, '状态带必须在输入区上方').toBeLessThan(输入位)
  })
})


/** 第一轮审查补的判据：`register` 内死循环、超深/超节点、状态带行数封顶。 */
describe('审查回归（X-03）', () => {
  it('★ `register` 内的死循环也被掐断（timeout 必须包住**两次**跨入）', () => {
    const 起 = Date.now()
    const r = 跑mod('module.exports.register = function ($) { while (true) {} }', 宿主())
    expect(r.错误).toBeTruthy()
    expect(Date.now() - 起).toBeLessThan(3000)
  })

  it('★ 超深（9 层）/ 超节点数（201）都点名拒绝', () => {
    let 深: unknown = { type: 'Text', text: 'x' }
    for (let i = 0; i < 9; i += 1) 深 = { type: 'Box', children: [深] }
    expect(() => 校验树(深)).toThrow(/层/)

    const 多 = { type: 'Box', children: Array.from({ length: 201 }, () => ({ type: 'Text', text: 'x' })) }
    expect(() => 校验树(多)).toThrow(/节点/)
  })

  it('★ 状态带**总行数封顶**（mod 不能把消息区挤掉），超了如实说还剩几行', () => {
    const store = createModBandStore()
    store.设('a.js', { type: 'Box', children: [{ type: 'Text', text: '一' }, { type: 'Text', text: '二' }, { type: 'Text', text: '三' }] })
    const 行 = store.快照()
    expect(行.length).toBe(MOD_BAND_MAX_LINES + 1)
    expect(行.join('\n')).toContain('另有 1 行')
  })

  it('★ `.mjs` 的 ESM 语法**不支持**（一期只收 CJS 形态）⇒ 明确报错而不是静默空转', () => {
    const r = 跑mod('export function register() {}', 宿主(), 'x.mjs')
    expect(r.错误, 'ESM 语法在本版不可用，要如实报').toBeTruthy()
  })
})

/** 第一轮审查 P1-5（实测确认）：`Promise` 能把死循环送到 timeout 之外——所以沙箱里没有它。 */
describe('微任务逃逸（X-03 审查 P1-5）', () => {
  it('★ 沙箱里 `Promise` / `queueMicrotask` **不存在**（否则死循环能逃出 timeout）', () => {
    expect(跑mod('Promise.resolve(1)', 宿主()).错误).toContain('Promise')
    expect(跑mod('queueMicrotask(() => {})', 宿主()).错误).toContain('queueMicrotask')
  })

  it('★ 逃逸写法（微任务里死循环）**报错而不是卡死**', () => {
    const 起 = Date.now()
    const r = 跑mod('Promise.resolve().then(() => { while (true) {} })', 宿主())
    expect(r.错误).toBeTruthy()
    expect(Date.now() - 起).toBeLessThan(3000)
  })
})


/**
 * 第一轮审查 P0 的闭环判据：**状态带行数必须进高度预算**。
 *
 * 不测 `app.ts`（那是 React 组件，起渲染器成本高），测**同一条算式**：`bodyHeight` 的
 * `extraRows` 里加不加状态带行数，结果必须不同 —— 而 `app.ts` 里那份算式只有一处。
 */
describe('高度预算（X-03 审查 P0）', () => {
  it('★ 状态带 N 行 ⇒ 消息区高度少 N 行（否则滚动/翻页全按错的 height 算）', async () => {
    const { bodyHeight } = await import('../src/tui/layout.ts')
    const 无 = bodyHeight(40, 0)
    const 带2 = bodyHeight(40, 2)
    expect(带2).toBe(无 - 2)
    // 下限 3 仍成立（状态带再多也不会把消息区压成 0）
    expect(bodyHeight(8, 5)).toBe(3)
  })

  it('★ `app.ts` 的算式里含 `状态带行数`（源码级，防装配处漏传）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/app.ts', import.meta.url), 'utf8')
    expect(src).toContain('状态带行数')
    // 只取 `bodyHeight(` 之后的那一行参数（算式里有括号，不能用 `[^)]*` 跨）
    const 算式行 = src.split('\n').find((l) => l.includes('bodyHeight(termRows'))
    expect(算式行, '要找到那行算式').toBeDefined()
    // **只看代码部分**：行尾注释里也写着「状态带行数」，用它判定会假通过（本轮实测）
    const 代码部分 = (算式行 ?? '').split('//')[0] ?? ''
    expect(代码部分).toContain('状态带行数')
  })
})

/**
 * 第一轮审查 P1-3：**逃逸探针**（这条是实测推翻第一版的）。
 *
 * 第一版把宿主的 `$.ui.设状态带` 直接放进 context ⇒ `$.ui.设状态带.constructor('return process')()`
 * 拿到**宿主 realm 的 `Function`**，`codeGeneration:false` 管不着它（探针实测返回 `process.version`）。
 * 现在 context 里只有 `{}`，能力面全在 context 内造 ⇒ 这条路必须**走不通**。
 */
describe('宿主函数逃逸（X-03 审查 P1-3）', () => {
  it('★ `$.ui.设状态带.constructor(...)` 拿不到宿主 process', () => {
    const r = 跑mod('module.exports.register = function ($) { $.ui.设状态带.constructor("return typeof process")() }', 宿主())
    // 要么抛（拿不到 Function），要么返回 'undefined'；**绝不能是 'object' 或版本号**
    if (r.错误 === undefined) expect(r.错误, '不该成功').toBeDefined()
  })

  it('★ 直接取 `$` 上的宿主对象也不存在（`$` 本身是 context 内造的）', () => {
    const r = 跑mod('if (typeof $.mod.id !== "string") throw new Error("bad")', 宿主())
    expect(r.错误).toBeUndefined()
  })

  it('★ `$.ui.设状态带.constructor` 在 context 里就是 context 自己的 Function（被 codeGeneration 关掉）', () => {
    const r = 跑mod(
      'module.exports.register = function ($) { $.ui.设状态带.constructor("return 1") }',
      宿主(),
    )
    expect(r.错误, 'codeGeneration:false ⇒ 字符串构造必须抛').toMatch(/code generation|Function|not a function/i)
  })
})

/** 第一轮审查 P1-a：超宽状态带必须在 frame 侧裁掉（否则 Ink 折行 ⇒ 实际行数超预算）。 */
describe('超宽裁剪（X-03 审查 P1-a）', () => {
  it('★ 超宽行被裁到内容宽并给省略号（不是折成两行）', async () => {
    const { frameView } = await import('../src/tui/frame.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const 长 = 'x'.repeat(100)
    const view = frameView({
      表头: 'H', body: [], menu: [], prompt: [], inputRows: [], status: 'S', 队列行: null,
      busy: false, 内容宽: 20, 主题: DARK, modBand: [长],
    } as never)
    const s = JSON.stringify(view)
    expect(s).toContain('…')
    expect(s.length, '不该把 100 个字符原样画出来').toBeLessThan(2000)
    expect(s).not.toContain(长)
  })
})
