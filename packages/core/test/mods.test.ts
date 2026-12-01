import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 编译mod } from '../src/mods/compile.ts'
import { 加载mods } from '../src/mods/loader.ts'
import { createModManager } from '../src/mods/manager.ts'
import { 跑mod } from '../src/mods/sandbox.ts'
import { createModBandStore, MOD_BAND_MAX_LINES } from '../src/mods/store.ts'
import { ModTreeError, MOD_MAX_DEPTH, MOD_MAX_NODES, MOD_MAX_TEXT, 校验树, 树文本行 } from '../src/mods/tree.ts'

/**
 * **插件 mods 的内核**（`X-03`，spec/mods.md）：`node:vm` 沙箱里跑插件模块，它报一棵声明式元素树。
 *
 * 判据钉四件事：①沙箱**真的没有** `process`/`require`，且死循环被 timeout 掐断；②树校验**点名拒绝**
 * （不认识的元素 / 超限额）；③`register` 才算一个 mod，坏的单个不拖垮别人；④状态带 store 的通知/快照语义。
 *
 * **渲染面的判据不在这里**：frame 位置、高度预算、超宽裁剪留在 `packages/cli/test/mods.test.ts`
 * （它们测的是 Ink 那一端，不是内核）。
 */
const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-mods-'))
  dirs.push(d)
  await writeFile(join(d, 'plugin.json'), JSON.stringify({ name: 'test' }), 'utf8')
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

  it('[AC-1] ★ 带 fsHost 时也不能经 `.constructor` 逃到宿主 process', () => {
    const 状态: string[] = []
    const 源码 = `
      module.exports.register = function ($) {
        var out
        try { out = String(__fsHostRef.constructor('return typeof process')()) } catch (e) { out = 'blocked' }
        $.ui.status(out)
      }
    `
    const r = 跑mod(源码, { ...宿主(), 设状态行: (t) => { 状态.push(t ?? '') } }, 'fs.tsx', '{}', () => 'ok')
    expect(r.错误).toBeUndefined()
    expect(状态).toEqual(['blocked'])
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

describe('非交互元素（AC-8）', () => {
  it('[AC-8] ★ JSX 的 Progress / Code / Link 构造器在沙箱里存在（不是只有裸对象可用）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box flexDirection="column">
          <Progress label="进度" value={1} max={2} />
          <Code source={"a\\nb"} path="x.ts" />
          <Link href="https://example.com" label="站点" />
        </Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'elements.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.面板).toMatchObject({
      type: 'Box',
      children: [
        { type: 'Progress', label: '进度', value: 1, max: 2 },
        { type: 'Code', source: 'a\nb', path: 'x.ts' },
        { type: 'Link', href: 'https://example.com', label: '站点' },
      ],
    })
  })

  it('[AC-8] ★ Progress / Code / Link 校验通过，并各自有终端文本回退', () => {
    const 树 = 校验树({
      type: 'Box',
      children: [
        { type: 'Progress', label: '下载', value: 1, max: 4 },
        { type: 'Code', source: 'a\nb', path: 'x.ts' },
        { type: 'Link', href: 'https://example.com', label: '站点' },
      ],
    })
    expect(树文本行(树)).toEqual(['下载 ███░░░░░░░ 25%', 'x.ts', 'a', 'b', '站点'])
  })

  it('[AC-8] ★ Link 只许 https / 本地回环；Progress 缺 label、Code.format 非 diff 都点名', () => {
    expect(() => 校验树({ type: 'Link', href: 'ftp://example.com' })).toThrow(/https 或本地回环/)
    expect(() => 校验树({ type: 'Link', href: 'http://evil.example.com' })).toThrow(/https 或本地回环/)
    expect(() => 校验树({ type: 'Progress' })).toThrow(/Progress 缺 label/)
    expect(() => 校验树({ type: 'Code', source: 'x', format: 'html' })).toThrow(/只认 diff/)
  })

  it('[AC-8] ★ Link 回环按 host 精确判：前缀/ userinfo / 子域绕过都拒，回环带端口放行', () => {
    for (const href of [
      'http://127.0.0.1.evil.com',
      'http://localhost@evil.com',
      'http://localhost.evil.com',
      'http://evil.com/127.0.0.1',
    ]) {
      expect(() => 校验树({ type: 'Link', href }), href).toThrow(/https 或本地回环/)
    }
    expect(校验树({ type: 'Link', href: 'http://localhost:8080/x' })).toMatchObject({ type: 'Link' })
    expect(校验树({ type: 'Link', href: 'http://127.0.0.1:3000' })).toMatchObject({ type: 'Link' })
    expect(校验树({ type: 'Link', href: 'http://[::1]:3000' })).toMatchObject({ type: 'Link' })
    expect(校验树({ type: 'Link', href: 'HTTPS://example.com' })).toMatchObject({ type: 'Link' })
  })

  it('[AC-8] ★ 长字段点名拒绝（Progress.label / Code.path / Link.label / Text.color）', () => {
    expect(() => 校验树({ type: 'Progress', label: 'x'.repeat(MOD_MAX_TEXT + 1) })).toThrow(/Progress.label/)
    expect(() => 校验树({ type: 'Code', source: 'x', path: 'p'.repeat(1025) })).toThrow(/Code.path/)
    expect(() => 校验树({ type: 'Link', href: 'https://x.test', label: 'x'.repeat(MOD_MAX_TEXT + 1) })).toThrow(/Link.label/)
    expect(() => 校验树({ type: 'Text', text: 'x', color: 'x'.repeat(257) })).toThrow(/Text.color/)
    expect(() => 校验树({ type: 'Progress', label: 'x', valueText: 'x'.repeat(MOD_MAX_TEXT + 1) })).toThrow(/Progress.valueText/)
    expect(() => 校验树({ type: 'Code', source: 'x', language: 'l'.repeat(1025) })).toThrow(/Code.language/)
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

/**
 * **`createModManager`**（`X-03` 演进）：CLI 与 server 共用的入口。
 *
 * 它要保证两件事，缺一件就会把「画界面」变成「起不来」：
 * ① 目录不存在 / 目录本身坏掉 ⇒ 空管理器，**不抛**；
 * ② 装上 / 快照 / 订阅与直调加载器一致（加载器只有这一份）。
 */
describe('ModManager（X-03 演进）', () => {
  it('[AC-3] ★ 目录不存在 ⇒ 空管理器，不抛', () => {
    const m = createModManager({ dir: join(tmpdir(), 'daluo-mods-none-xyz'), 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.坏掉).toEqual([])
    expect(m.快照()).toEqual([])
  })

  it('★ 日志自己抛，也不从 createModManager 漏出', async () => {
    const dir = await 临时目录()
    const 文件 = join(dir, 'not-a-dir')
    await writeFile(文件, 'x', 'utf8')
    expect(() => createModManager({ dir: 文件, 日志: () => { throw new Error('boom') } })).not.toThrow()
  })

  it('[AC-3] ★ 目录不可读（给的是文件）⇒ 按没有 mod 继续，不抛', async () => {
    const dir = await 临时目录()
    const 文件 = join(dir, 'not-a-dir')
    await writeFile(文件, 'x', 'utf8')
    const 日志: string[] = []
    const m = createModManager({ dir: 文件, 日志: (_level, 文本) => { 日志.push(文本) } })
    expect(m.快照()).toEqual([])
    expect(日志.join('\n'), '失败原因要进诊断面，不许静默').toContain('mods 目录读不了')
  })

  it('★ 面板树s 同版本返回同一引用（useSyncExternalStore 要求）', () => {
    const m = createModManager({ dir: join(tmpdir(), 'daluo-mods-none-pane-xyz'), 日志: () => {} })
    const 一 = m.面板树s()
    expect(m.面板树s()).toBe(一)
  })

  it('[AC-3] ★ 装上 / 快照 / 订阅与直调加载器一致', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hello.js'), 'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"你好"}) }\n', 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.装上).toEqual(['hello.js'])
    expect(m.快照()).toEqual(['你好'])
    expect(m.mods()).toEqual(['hello.js'])
    let 通知 = 0
    m.订阅(() => { 通知 += 1 })
    expect(通知, '加载期已结束，订阅不会补发').toBe(0)
  })
})

/**
 * **编译**（`X-03` 演进，AC-6）：TSX / TS / ESM 都逐文件转成 CJS，再进同一个沙箱。
 *
 * 判据只钉「真的能跑」：JSX 元素树、ESM 的 `export`、TS 的类型标注、语法错误的隔离。
 * 不做 sourcemap/多文件 import 的判据——那是下一刀（spec 边界如实写）。
 */
describe('编译（AC-6）', () => {
  it('[AC-6] ★ TSX：JSX 经 classic pragma 变成声明式树', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设状态带(
          <Box flexDirection="column">
            <Text color="red">你好</Text>
            <Text bold>世界</Text>
          </Box>
        )
      }
    `
    const r = 跑mod(编译mod(源码, 'card.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.树).toEqual({
      type: 'Box',
      flexDirection: 'column',
      children: [
        { type: 'Text', text: '你好', color: 'red' },
        { type: 'Text', text: '世界', bold: true },
      ],
    })
  })

  it('[AC-6] ★ ESM：`export function register` 编译成 CJS 后可用', () => {
    const r = 跑mod(
      编译mod('export function register($) { $.ui.设状态带({ type: "Text", text: "ESM" }) }', 'card.mjs'),
      宿主(),
    )
    expect(r.错误).toBeUndefined()
    expect(r.注册了).toBe(true)
    expect(r.树).toEqual({ type: 'Text', text: 'ESM' })
  })

  it('[AC-6] ★ TS：类型标注被剥掉，运行时不受影响', () => {
    const 源码 = `
      type Props = { text: string }
      export function register($: { ui: { 设状态带: (t: unknown) => void } }): void {
        const p: Props = { text: "带类型" }
        $.ui.设状态带({ type: "Text", text: p.text })
      }
    `
    const r = 跑mod(编译mod(源码, 'card.ts'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.树).toEqual({ type: 'Text', text: '带类型' })
  })

  it('[AC-6] ★ 语法错误 ⇒ 编译失败点名文件，不拖垮别的 mod', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'good.js'), 'module.exports.register = function ($) { $.ui.设状态带({type:"Text",text:"好"}) }\n', 'utf8')
    await writeFile(join(dir, 'broken.tsx'), 'module.exports.register = function ($) { <Box>\n', 'utf8')
    const r = 加载mods({ dir, 日志: () => {} })
    expect(r.装上).toEqual(['good.js'])
    expect(r.坏掉.map((b) => b.文件)).toEqual(['broken.tsx'])
    expect(r.坏掉[0]?.原因).toContain('编译失败')
    // 坏 mod 留在面上（`⚠` 行），好 mod 照常画——这正是「不拖垮别人」的可见形态
    expect(r.商店.快照().join('\n')).toContain('好')
    expect(r.商店.快照().join('\n')).toContain('⚠ mod broken.tsx 坏了')
  })
})

/**
 * **交互回传**（`X-03` 演进，AC-9）：`Button` 的 `onPress` 留在沙箱内，宿主经实例调用，
 * 每次调用仍受 timeout 与 JSON 收尾约束。
 */
describe('交互回传（AC-9）', () => {
  it('[AC-9] ★ 点两次按钮：状态带随回调更新，回调只在沙箱内执行', () => {
    const 源码 = `
      module.exports.register = function ($) {
        var n = 0
        $.ui.设面板(
          <Box>
            <Button key="go" label="点我" onPress={function () {
              n = n + 1
              $.ui.设状态带(<Text>{"点了" + n}</Text>)
            }} />
          </Box>
        )
      }
    `
    const r = 跑mod(编译mod(源码, 'panel.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.面板, '面板树不带函数，只带 key/label').toEqual({
      type: 'Box',
      children: [{ type: 'Button', key: 'go', label: '点我' }],
    })
    expect(r.实例).toBeDefined()
    const 一 = r.实例!.调用('press', 'go')
    expect(一.错误).toBeUndefined()
    expect(一.树).toEqual({ type: 'Text', text: '点了1' })
    const 二 = r.实例!.调用('press', 'go')
    expect(二.树).toEqual({ type: 'Text', text: '点了2' })
  })

  it('[AC-9] ★ 不存在的 key / 回调抛错都如实报，不崩宿主', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="boom" label="炸" onPress={function () { throw new Error("按炸了") }} /></Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'panel.tsx'), 宿主())
    expect(r.实例!.调用('press', 'nope').错误).toContain('没有这个回调')
    expect(r.实例!.调用('press', 'boom').错误).toContain('按炸了')
  })

  it('[AC-9] ★ Button 缺 key / label / 空 label / variant 非法都点名拒绝', () => {
    expect(() => 校验树({ type: 'Button', label: 'x' })).toThrow(/Button 缺 key/)
    expect(() => 校验树({ type: 'Button', key: 'k' })).toThrow(/Button 缺 label/)
    expect(() => 校验树({ type: 'Button', key: 'k', label: '' })).toThrow(/Button 缺 label/)
    expect(() => 校验树({ type: 'Button', key: 'k', label: 'x', variant: 'danger' })).toThrow(/variant/)
  })

  it('[AC-9] ★ 稳定 key 在 onPress 里重画面板是正常模式（不判重复）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        var n = 0
        function 画() {
          $.ui.设面板(<Box><Button key="go" label={"点了" + n} onPress={function () { n = n + 1; 画() }} /></Box>)
        }
        画()
      }
    `
    const r = 跑mod(编译mod(源码, 'stable.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    const 结果 = r.实例!.调用('press', 'go')
    expect(结果.错误, '稳定 key 重渲染不该报重复').toBeUndefined()
    expect(结果.面板).toEqual({ type: 'Box', children: [{ type: 'Button', key: 'go', label: '点了1' }] })
  })

  it('[AC-9] ★ band 与 pane 共用 key 命名空间：跨树同 key 也报坏，且不半应用', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设状态带(<Box><Button key="go" label="带" onPress={function () {}} /></Box>)
        $.ui.设面板(<Box><Button key="go" label="面板" onPress={function () {}} /></Box>)
      }
    `
    const 收集: { 树?: unknown } = {}
    const r = 跑mod(编译mod(源码, 'cross.tsx'), 宿主(收集))
    expect(r.错误).toContain('Button key 重复')
    expect(收集.树, '跨树校验失败时 band 不该已进 store').toBeUndefined()
  })

  it('[AC-9] ★ 控件整个从树里移除后，旧 key 不能再触发（按 band+pane 并集剪枝）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'gone.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="a" label="A" onPress={function () {
          $.ui.设面板(<Box><Text>没有按钮了</Text></Box>)
        }} /></Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.事件('gone.tsx', 'press', 'a').错误).toBeUndefined()
    expect(m.事件('gone.tsx', 'press', 'a').错误).toContain('没有这个回调')
  })

  it('[AC-9] ★ 只更新 band 时，面板按钮的回调不被误删', () => {
    const 源码 = `
      module.exports.register = function ($) {
        var n = 0
        $.ui.设面板(<Box><Button key="p" label="P" onPress={function () {
          n = n + 1
          $.ui.设状态带(<Text>{"n=" + n}</Text>)
        }} /></Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'band.tsx'), 宿主())
    expect(r.实例!.调用('press', 'p').树).toEqual({ type: 'Text', text: 'n=1' })
    expect(r.实例!.调用('press', 'p').错误).toBeUndefined()
    expect(r.实例!.调用('press', 'p').树).toEqual({ type: 'Text', text: 'n=3' })
  })

  it('[AC-9] ★ 失败帧不污染旧按钮：跨树报错后旧 key 仍调上一帧闭包', () => {
    const 日志: string[] = []
    const 源码 = `
      module.exports.register = function ($) {
        var 老N = 0
        $.ui.设面板(<Box><Button key="go" label="old" onPress={function () {
          老N = 老N + 1
          $.log("old:" + 老N)
          $.ui.设状态带(<Box><Button key="go" label="band" onPress={function () { $.log("new") }} /></Box>)
          $.ui.设面板(<Box><Button key="go" label="pane" onPress={function () { $.log("new") }} /></Box>)
        }} /></Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'rollback.tsx'), { ...宿主(), 日志: (_l, t) => { 日志.push(t) } })
    const 一 = r.实例!.调用('press', 'go')
    expect(一.错误).toContain('Button key 重复')
    const 二 = r.实例!.调用('press', 'go')
    expect(二.错误).toContain('Button key 重复')
    expect(日志).toContain('old:1')
    expect(日志, '第二次仍应是旧闭包（失败帧未 commit）').toContain('old:2')
    expect(日志, '失败帧的新闭包不该被调用').not.toContain('new')
  })

  it('[AC-9] ★ 重渲染去掉 onPress 后旧回调被清掉（不能拿上一帧的闭包）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        var n = 0
        function 画(带回调) {
          $.ui.设面板(<Box><Button key="go" label="B" onPress={带回调 ? function () {
            n = n + 1
            画(false)
            $.ui.设状态带(<Text>{"n=" + n}</Text>)
          } : undefined} /></Box>)
        }
        画(true)
      }
    `
    const r = 跑mod(编译mod(源码, 'clear.tsx'), 宿主())
    const 一 = r.实例!.调用('press', 'go')
    expect(一.树).toEqual({ type: 'Text', text: 'n=1' })
    const 二 = r.实例!.调用('press', 'go')
    expect(二.错误, '去掉 onPress 后不该再触发旧闭包').toContain('没有这个回调')
  })

  it('★ 重复 Button key 点名报坏（同一棵树内）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="dup" label="A" onPress={function () {}} />
          <Button key="dup" label="B" onPress={function () {}} />
        </Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'dup.tsx'), 宿主())
    expect(r.错误).toContain('Button key 重复')
  })

  it('★ 事件参数不再写 context 属性：mod 定义 setter 死循环也挂不住宿主', () => {
    const 源码 = `
      module.exports.register = function ($) {
        Object.defineProperty(globalThis, '__调用参数', {
          set: function () { while (true) {} },
          get: function () { return '{}' }
        })
        $.ui.设面板(<Box><Button key="go" label="点" onPress={function () { $.ui.设状态带(<Text>ok</Text>) }} /></Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'param.tsx'), 宿主())
    const 起 = Date.now()
    const 结果 = r.实例!.调用('press', 'go')
    expect(结果.错误).toBeUndefined()
    expect(结果.树).toEqual({ type: 'Text', text: 'ok' })
    expect(Date.now() - 起).toBeLessThan(3000)
  })
})

describe('Svg / Markdown（AC-14）', () => {
  it('[AC-14] ★ JSX 构造器 + 校验：Svg 要 alt/尺寸上限，Markdown 要 text', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box flexDirection="column">
          <Svg source={"<svg></svg>"} alt="示意图" width={120} />
          <Markdown text={"# 标题"} />
        </Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'media.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.面板).toMatchObject({
      type: 'Box',
      children: [
        { type: 'Svg', source: '<svg></svg>', alt: '示意图', width: 120 },
        { type: 'Markdown', text: '# 标题' },
      ],
    })
    expect(() => 校验树({ type: 'Svg', source: '<svg/>' })).toThrow(/缺 alt/)
    expect(() => 校验树({ type: 'Svg', source: '<svg/>', alt: 'a', width: 5000 })).toThrow(/1..4096/)
    expect(() => 校验树({ type: 'Markdown' })).toThrow(/Markdown.text/)
    // 孤立代理会让 web 的 encodeURIComponent 抛 URIError → 校验层拒
    expect(() => 校验树({ type: 'Svg', source: '\uD800', alt: 'a' })).toThrow(/孤立 UTF-16 代理/)
    expect(() => 校验树({ type: 'Svg', source: '', alt: 'a' })).toThrow(/非空/)
    expect(() => 校验树({ type: 'Svg', source: '<svg/>', alt: '   ' })).toThrow(/缺 alt/)
    expect(() => 校验树({ type: 'Svg', source: 123, alt: 'a' })).toThrow(/Svg.source/)
    expect(() => 校验树({ type: 'Svg', source: '   ', alt: 'a' })).toThrow(/非空白/)
    expect(() => 校验树({ type: 'Svg', source: '<svg/>', alt: '\uD800' })).toThrow(/alt 含孤立/)
    expect(() => 校验树({ type: 'Svg', source: '<svg/>', alt: 123 })).toThrow(/alt 不是字符串/)
    // JSX 构造器不再 String() 强转：写错类型交给校验点名
    const 错 = 跑mod(编译mod('module.exports.register = function ($) { $.ui.设面板(<Svg source={123} alt="a" />) }', 'bad.tsx'), 宿主())
    expect(错.错误).toContain('Svg.source')
  })

  it('[AC-14] ★ 终端回退：Svg 给可读文本，Markdown 原样按行', () => {
    expect(树文本行(校验树({ type: 'Svg', source: '<svg/>', alt: '架构图' }))).toEqual(['[图：架构图]'])
    expect(树文本行(校验树({ type: 'Markdown', text: 'a\nb' }))).toEqual(['a', 'b'])
  })
})

describe('$.clock.after（AC-27）', () => {
  it('[AC-27] ★ 到点执行回调并应用状态', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'later.tsx'), `
      module.exports.register = function ($) {
        $.clock.after(200, function () { $.ui.status("later") })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.状态行s()).toEqual([])
    await new Promise((r) => setTimeout(r, 300))
    expect(m.状态行s()).toEqual(['later'])
  }, 3000)
})

describe('$.clock.every（AC-28）', () => {
  it('[AC-28] ★ 到点重复触发，日志累积', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'tick.tsx'), `
      module.exports.register = function ($) {
        $.clock.every(200, function () { $.ui.log("tick") })
      }
    `, 'utf8')
    const 日志: string[] = []
    createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    await new Promise((r) => setTimeout(r, 520))
    expect(日志.filter((t) => t === 'tick').length).toBeGreaterThanOrEqual(2)
  }, 3000)
})

describe('$.command.register（AC-30）', () => {
  it('[AC-30] ★ 命令声明经 manager 可见；重复/超限报错', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'cmd.tsx'), `
      module.exports.register = function ($) {
        $.command.register("modernize", { description: "迁一代" })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.命令s()).toEqual([{ id: 'cmd.tsx', commands: { modernize: { description: '迁一代' } } }])
  })

  it('[AC-30] ★ 重名报错；第 33 个报超限（坏 mod 的声明不进命令面）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'dup.tsx'), `
      module.exports.register = function ($) {
        $.command.register("x", { description: "一" })
        $.command.register("x", { description: "二" })
      }
    `, 'utf8')
    await writeFile(join(dir, 'many.tsx'), `
      module.exports.register = function ($) {
        for (var i = 0; i < 33; i++) $.command.register("c" + i, {})
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.坏掉.find((b) => b.文件 === 'dup.tsx')?.原因).toContain('命令重复')
    expect(m.坏掉.find((b) => b.文件 === 'many.tsx')?.原因).toContain('最多 32')
    expect(m.命令s()).toEqual([])
  })

  it('[AC-30] ★ 钩子帧里注册的命令也回流（不只 press/run）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hook.tsx'), `
      module.exports.register = function ($, on) {
        on("session.start", function () {
          $.command.register("late", { description: "钩子里加", run: function () { $.ui.status("late-ran") } })
        })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.命令s()).toEqual([])
    m.钩子('session.start', {})
    expect(m.命令s()).toEqual([{ id: 'hook.tsx', commands: { late: { description: '钩子里加' } } }])
    expect(m.运行命令('hook.tsx', 'late').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['late-ran'])
  })

  it('[AC-30] ★ __proto__ 作命令名是普通键：可注册、可执行', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'proto.tsx'), `
      module.exports.register = function ($) {
        $.command.register("__proto__", { run: function () { $.ui.status("proto-ran") } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('proto.tsx', '__proto__').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['proto-ran'])
  })

  it('[AC-30] ★ 命令名不能含空白；run 给非函数报错（坏 mod 留在面上）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'ws.tsx'), 'module.exports.register = function ($) { $.command.register("a b", {}) }\n', 'utf8')
    await writeFile(join(dir, 'fn.tsx'), 'module.exports.register = function ($) { $.command.register("x", { run: 1 }) }\n', 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.坏掉.some((b) => b.文件 === 'ws.tsx' && b.原因.includes('不能含空白'))).toBe(true)
    expect(m.坏掉.some((b) => b.文件 === 'fn.tsx' && b.原因.includes('需要函数'))).toBe(true)
    expect(m.命令s()).toEqual([])
  })
})

describe('$.command.run 执行面（AC-32）', () => {
  it('[AC-32] ★ 运行命令：run 收到参数，status / 树 / store 被应用且 store 持久', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'run.tsx'), `
      module.exports.register = function ($) {
        $.ui.status("init:" + String($.store.get("last")))
        $.command.register("hi", { description: "打个招呼", run: function (args) {
          $.store.set("last", args)
          $.ui.status("hi:" + args)
          $.ui.设状态带({ type: "Text", text: "ran" })
        } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.状态行s()).toEqual(['init:undefined'])
    // 声明里不带 handler（函数不进快照/协议）
    expect(m.命令s()).toEqual([{ id: 'run.tsx', commands: { hi: { description: '打个招呼' } } }])
    const r = m.运行命令('run.tsx', 'hi', '世界')
    expect(r.错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['hi:世界'])
    expect(m.树s().get('run.tsx')).toMatchObject({ type: 'Text', text: 'ran' })
    // store 真落盘：重载后 register 读到上一次 run 写的值
    const 再 = createModManager({ dir, 日志: () => {} })
    expect(再.状态行s()).toEqual(['init:世界'])
  })

  it('[AC-32] ★ 未知 id / 未知 name / 没有 run 实现都报错', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'bare.tsx'), `
      module.exports.register = function ($) {
        $.command.register("bare", { description: "只有说明" })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('没有.tsx', 'bare').错误).toContain('没有这个 mod')
    expect(m.运行命令('bare.tsx', 'nope').错误).toContain('没有这条命令')
    expect(m.运行命令('bare.tsx', 'bare').错误).toContain('没有可执行实现')
  })

  it('[AC-32] ★ run 抛错返回原话；死循环被 5s 预算掐断', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'bad.tsx'), `
      module.exports.register = function ($) {
        $.command.register("boom", { run: function () { throw new Error("炸了") } })
        $.command.register("spin", { run: function () { while (true) {} } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('bad.tsx', 'boom').错误).toContain('炸了')
    const 起 = Date.now()
    const r = m.运行命令('bad.tsx', 'spin')
    expect(r.错误).toBeTruthy()
    expect(Date.now() - 起, '要在 5s 预算附近回来，而不是永远').toBeLessThan(8000)
    expect(Date.now() - 起, '不是「立刻因别的原因失败」').toBeGreaterThan(4500)
  }, 12_000)

  it('[AC-32] ★ run 里新注册的命令立刻可运行（handler 留在 context 内）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'dyn.tsx'), `
      module.exports.register = function ($) {
        $.command.register("add", { run: function () {
          $.command.register("later", { description: "后加", run: function () { $.ui.status("later-ran") } })
        } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('dyn.tsx', 'add').错误).toBeUndefined()
    // 新命令的声明要出现在命令快照里，且能执行
    expect(m.命令s()[0]?.commands.later).toEqual({ description: '后加' })
    expect(m.运行命令('dyn.tsx', 'later').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['later-ran'])
  })

  it('[AC-32] ★ 超时命令写过的 store 会回滚，不会被下一帧带出去', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'residue.tsx'), `
      module.exports.register = function ($) {
        $.store.set("k", "base")
        $.command.register("spin", { run: function () { $.store.set("k", "half"); while (true) {} } })
        $.command.register("peek", { run: function () { $.ui.status("k=" + String($.store.get("k"))) } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('residue.tsx', 'spin').错误).toBeTruthy()
    expect(m.运行命令('residue.tsx', 'peek').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['k=base'])
  }, 12_000)

  it('[AC-32] ★ args 原样交给 run（引号/换行/反引号），超 8192 字符拒绝', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'args.tsx'), `
      module.exports.register = function ($) {
        $.command.register("echo", { run: function (args) { $.ui.status("len=" + String(args.length) + ":" + args) } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    // 引号/反引号/换行/`${}` 都不能穿出参数内联
    const 参数 = 'a"b`c\nd\te${globalThis.process}'
    expect(m.运行命令('args.tsx', 'echo', 参数).错误).toBeUndefined()
    expect(m.状态行s()).toEqual([`len=${String(参数.length)}:${参数}`])
    expect(m.运行命令('args.tsx', 'echo', 'x'.repeat(8193)).错误).toContain('8192')
    expect(m.运行命令('args.tsx', 'echo', 'x'.repeat(8192)).错误).toBeUndefined()
  })

  it('[AC-32] ★ press 里注册的命令立刻出现在命令面（不用等下一次 run）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'press.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="add" label="加" onPress={function () {
            $.command.register("fromPress", { description: "按下才有", run: function () { $.ui.status("ran") } })
          }} />
        </Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.命令s()).toEqual([])
    expect(m.事件('press.tsx', 'press', 'add').错误).toBeUndefined()
    expect(m.命令s()).toEqual([{ id: 'press.tsx', commands: { fromPress: { description: '按下才有' } } }])
  })

  it('[AC-32] ★ 命令里注册 $.clock 被明确拒绝（不静默吃掉定时器配额）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'clockcmd.tsx'), `
      module.exports.register = function ($) {
        $.command.register("timer", { run: function () {
          $.clock.after(1000, function () { $.ui.status("never") })
        } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('clockcmd.tsx', 'timer').错误).toContain('只能在 register 里注册')
    expect(m.状态行s()).toEqual([])
  })
})

describe('插件包加载边界（AC-21）', () => {
  it('[AC-21] ★ manifest 声明过但全无效 ⇒ 不回退扫包根源码', async () => {
    const 根 = await mkdtemp(join(tmpdir(), 'daluo-mods-decl-'))
    dirs.push(根)
    const 包 = join(根, 'p')
    await mkdir(包, { recursive: true })
    await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'p', mods: ['missing.ts'] }), 'utf8')
    await writeFile(join(包, 'stray.tsx'), 'module.exports.register = function ($) { $.ui.status("stray") }', 'utf8')
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toEqual([])
    expect(m.状态行s()).toEqual([])
  })

  it('[AC-21] ★ 坏 root manifest 不拖垮子包目录', async () => {
    const 根 = await mkdtemp(join(tmpdir(), 'daluo-mods-badroot-'))
    dirs.push(根)
    await writeFile(join(根, 'plugin.json'), '{not json', 'utf8')
    const 子 = join(根, 'good')
    await mkdir(子, { recursive: true })
    await writeFile(join(子, 'plugin.json'), JSON.stringify({ name: 'good', mods: ['good.tsx'] }), 'utf8')
    await writeFile(join(子, 'good.tsx'), 'module.exports.register = function ($) { $.ui.status("good") }', 'utf8')
    const m = createModManager({ dir: 根, 日志: () => {} })
    expect(m.装上).toContain('good.tsx')
    expect(m.状态行s()).toEqual(['good'])
  })
})

describe('CC commands/*.md → 提示词命令（AC-35）', () => {
  it('[AC-35] ★ 加载后命令面可见（id=包名）；执行展开模板并交给 $.prompt', async () => {
    const dir = await 临时目录()
    await mkdir(join(dir, 'commands'), { recursive: true })
    await writeFile(join(dir, 'commands', 'migrate.md'), `---
description: 迁一代
argument-hint: <路径>
---
迁移 $1，参数：$ARGUMENTS
`, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.命令s()).toEqual([{ id: 'test', commands: { migrate: { description: '迁一代', argumentHint: '<路径>', prompt: true } } }])
    expect(m.命令ids()).toContain('test')
    expect(m.运行命令('test', 'migrate', 'a b').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ id: 'test', kind: 'submit', text: '迁移 a，参数：a b' }])
  })

  it('[AC-35] ★ 展开后为空 ⇒ 明确报错（不假装成功）', async () => {
    const dir = await 临时目录()
    await mkdir(join(dir, 'commands'), { recursive: true })
    await writeFile(join(dir, 'commands', 'need.md'), '$1', 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('test', 'need').错误).toContain('展开后为空')
    expect(m.prompt请求s()).toEqual([])
  })

  it('[AC-35] ★ 坏命令只告警不加载；`.MD` 大写扩展名也收集', async () => {
    const dir = await 临时目录()
    await mkdir(join(dir, 'commands'), { recursive: true })
    await writeFile(join(dir, 'commands', 'good.md'), '好的', 'utf8')
    await writeFile(join(dir, 'commands', 'UPPER.MD'), '大写的也收', 'utf8')
    await writeFile(join(dir, 'commands', 'bad.md'), '---\ndescription: 没闭合', 'utf8')
    await writeFile(join(dir, 'commands', 'empty.md'), '---\ndescription: x\n---\n', 'utf8')
    const 日志: string[] = []
    const m = createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    expect(Object.keys(m.命令s()[0]!.commands).sort()).toEqual(['UPPER', 'good'])
    expect(日志.join('\n')).toContain('解析失败')
  })

  it('[AC-35] ★ 没有对应 mod 的命令 id 也能执行提示词命令；未知命令报错', async () => {
    const dir = await 临时目录()
    await mkdir(join(dir, 'commands'), { recursive: true })
    await writeFile(join(dir, 'commands', 'plan.md'), '按 $ARGUMENTS 做计划', 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    // 这个包里没有任何源码 mod，只有命令 md
    expect(m.装上).toEqual([])
    expect(m.运行命令('test', 'plan', '重构').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ kind: 'submit', text: '按 重构 做计划' }])
    expect(m.运行命令('test', 'nope').错误).toContain('没有这条命令')
  })
})

describe('插件包命令面边界（AC-35）', () => {
  it('[AC-35] ★ 两个包同名 ⇒ 保留第一个并告警（不静默覆盖）', async () => {
    const 根 = await mkdtemp(join(tmpdir(), 'daluo-cmd-dup-'))
    dirs.push(根)
    for (const [目录, 命令] of [['a', 'one'], ['b', 'two']] as const) {
      const 包 = join(根, 目录)
      await mkdir(join(包, 'commands'), { recursive: true })
      await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'same' }), 'utf8')
      await writeFile(join(包, 'commands', `${命令}.md`), '正文', 'utf8')
    }
    const 日志: string[] = []
    const m = createModManager({ dir: 根, 日志: (_l, t) => { 日志.push(t) } })
    expect(m.命令s()).toEqual([{ id: 'same', commands: { one: { description: '', prompt: true } } }])
    expect(日志.join('\n')).toContain('重名')
  })
})

describe('$.turn.abort（AC-34）', () => {
  it('[AC-34] ★ 默认收轮目标收到原因（钩子/命令/按钮都行）；没有目标时 no-op', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'abort.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function () { $.turn.abort("太久了") })
        $.command.register("go", { run: function () { $.turn.abort() } })
        $.ui.设面板(<Box><Button key="b" label="B" onPress={function () { $.turn.abort("按钮") }} /></Box>)
      }
    `, 'utf8')
    const 收: string[] = []
    const m = createModManager({ dir, 日志: () => {}, 收当前轮: (r) => { 收.push(r) } })
    m.钩子('turn.start', {})
    expect(收).toEqual(['太久了'])
    m.运行命令('abort.tsx', 'go')
    expect(收).toEqual(['太久了', 'mod-abort'])
    m.事件('abort.tsx', 'press', 'b')
    expect(收).toEqual(['太久了', 'mod-abort', '按钮'])
    // 没有收轮目标：no-op，不抛
    const 无 = createModManager({ dir, 日志: () => {} })
    expect(() => 无.钩子('turn.start', {})).not.toThrow()
  })

  it('[AC-34] ★ 钩子内的收轮覆盖默认目标（server 的本 run）；结束后恢复默认', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'abort2.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function () { $.turn.abort("本run") })
      }
    `, 'utf8')
    const 默认: string[] = []
    const 覆盖: string[] = []
    const m = createModManager({ dir, 日志: () => {}, 收当前轮: (r) => { 默认.push(r) } })
    m.钩子('turn.start', {}, { 收当前轮: (r) => { 覆盖.push(r) } })
    expect(覆盖).toEqual(['本run'])
    expect(默认).toEqual([])
    m.钩子('turn.start', {})
    expect(默认).toEqual(['本run'])
  })

  it('[AC-34] ★ 原因截 200 字符', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'abort3.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function () { $.turn.abort("x".repeat(300)) })
      }
    `, 'utf8')
    const 收: string[] = []
    const m = createModManager({ dir, 日志: () => {}, 收当前轮: (r) => { 收.push(r) } })
    m.钩子('turn.start', {})
    expect(收[0]?.length).toBe(200)
  })
})

describe('$.ui.open 一次性（AC-37）', () => {
  it('[AC-37] ★ 每次 open 带单调 seq；没有新 open 的帧不重设（版本不涨）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'open2.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="n" label="N" onPress={function () {}} /><Button key="b" label="B" onPress={function () { $.ui.open({ rows: 5 }) }} /></Box>)
        $.ui.open({ focus: true })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const 首 = m.打开s()
    expect(首).toHaveLength(1)
    const v0 = m.版本()
    m.事件('open2.tsx', 'press', 'n')
    // 帧里 open 已读清：不重新设、不会把版本顶起来
    expect(m.版本()).toBe(v0)
    expect(m.打开s()[0]?.seq).toBe(首[0]?.seq)
    // 新的 open 才有新 seq（且同一 store 代际不变）
    const 前 = m.打开s()[0]!
    m.事件('open2.tsx', 'press', 'b')
    const 后 = m.打开s()[0]!
    expect(后.seq).toBeGreaterThan(前.seq)
    expect(后.epoch).toBe(前.epoch)
  })
})

describe('CC 对抗验收回归（2026-12-01）', () => {
  it('[AC-1] ★ 宿主异常也不能成为逃逸通道（e.constructor.constructor）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'err.tsx'), `
      module.exports.register = function ($) {
        $.command.register("probe", { run: function () {
          try { $.fs.read("nope.txt") } catch (e) {
            try { $.ui.status("esc:" + String(e.constructor.constructor("return typeof process")())) }
            catch (e2) { $.ui.status("blocked") }
          }
        } })
      }
    `, 'utf8')
    const 工作区 = await mkdtemp(join(tmpdir(), 'daluo-fs-ws-'))
    dirs.push(工作区)
    const m = createModManager({ dir, workspace: 工作区, 日志: () => {} })
    expect(m.运行命令('err.tsx', 'probe').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['blocked'])
  })

  it('[AC-24] ★ 工作区里的 symlink 指向区外 ⇒ 写被拒、区外文件不变', async () => {
    const 工作区 = await mkdtemp(join(tmpdir(), 'daluo-fs-ws-'))
    const 外 = await mkdtemp(join(tmpdir(), 'daluo-fs-out-'))
    dirs.push(工作区, 外)
    await writeFile(join(外, 'victim.txt'), 'orig', 'utf8')
    await symlink(外, join(工作区, 'link'))
    const dir = await 临时目录()
    await writeFile(join(dir, 'fslink.tsx'), `
      module.exports.register = function ($) {
        $.command.register("go", { run: function () {
          try { $.fs.write("link/victim.txt", "pwn"); $.ui.status("wrote") } catch (e) { $.ui.status("blocked") }
        } })
      }
    `, 'utf8')
    const m = createModManager({ dir, workspace: 工作区, 日志: () => {} })
    expect(m.运行命令('fslink.tsx', 'go').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['blocked'])
    expect(await readFile(join(外, 'victim.txt'), 'utf8')).toBe('orig')
  })

  it('[AC-22] ★ 设面板(null) 等价 close：面板真的清掉', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'nullpane.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Button key="x" label="X" onPress={function () { $.ui.设面板(null) }} /></Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.面板s().size).toBe(1)
    expect(m.事件('nullpane.tsx', 'press', 'x').错误).toBeUndefined()
    expect(m.面板s().size).toBe(0)
  })

  it('[AC-22] ★ 没有面板时 close() 也能清掉 open 请求', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'open.tsx'), `
      module.exports.register = function ($) {
        $.ui.open({ focus: true })
        $.command.register("close", { run: function () { $.ui.close() } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.打开s().length).toBe(1)
    expect(m.运行命令('open.tsx', 'close').错误).toBeUndefined()
    expect(m.打开s()).toEqual([])
  })

  it('[AC-29] ★ 退订真的移除监听（不是只减计数）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'unsub.tsx'), `
      module.exports.register = function ($) {
        var off = $.noun.on("x", function () { $.ui.status("hit") })
        off()
        $.noun.event("x")
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.状态行s()).toEqual([])
  })

  it('[AC-27] ★ 定时回调里新画的 Button 也能触发', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'timerbtn.tsx'), `
      module.exports.register = function ($) {
        $.clock.after(200, function () {
          $.ui.设状态带(<Button key="later" label="L" onPress={function () { $.ui.status("pressed") }} />)
        })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    await new Promise((r) => setTimeout(r, 320))
    expect(m.事件('timerbtn.tsx', 'press', 'later').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['pressed'])
  }, 3000)

  it('[AC-17] ★ status 超长截到 500（不让一条状态撑大 GET /mods）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'long.tsx'), `
      module.exports.register = function ($) { $.ui.status("x".repeat(600)) }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.状态行s()[0]?.length).toBe(500)
  })
})

describe('跨 mod $.noun 广播（AC-38）', () => {
  it('[AC-38] ★ A 发 B 收：发送方自己的监听仍同步先执行，B 的 status/树也更新', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($) {
        $.noun.on("ping", function (v) { $.ui.status("A:" + v.n) })
        $.command.register("go", { run: function () { $.noun.event("ping", { n: 7 }) } })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        $.noun.on("ping", function (v) { $.ui.status("B:" + v.n); $.ui.设状态带(<Text>{"b" + v.n}</Text>) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('a.tsx', 'go').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['A:7', 'B:7'])
    expect(m.树s().get('b.tsx')).toMatchObject({ type: 'Text', text: 'b7' })
  })

  it('[AC-38] ★ 链式广播：B 的监听里再发 y，C 收得到', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($) {
        $.command.register("go", { run: function () { $.noun.event("x", {}) } })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($) {
        $.noun.on("x", function () { $.noun.event("y", { from: "b" }) })
      }
    `, 'utf8')
    await writeFile(join(dir, 'c.tsx'), `
      module.exports.register = function ($) {
        $.noun.on("y", function (v) { $.ui.status("C:" + v.from) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('a.tsx', 'go').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['C:b'])
  })

  it('[AC-38] ★ 同 mod 自递归有界，链式跨 mod 仍收到（不再指望栈溢出）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($) {
        $.noun.on("x", function (v) {
          if (v.n < 3) $.noun.event("x", { n: v.n + 1 })
        })
        $.command.register("go", { run: function () { $.noun.event("x", { n: 0 }) } })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($) {
        var 次 = 0
        $.noun.on("x", function () { $.ui.status("B:" + (++次)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('a.tsx', 'go').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['B:4'])
  })

  it('[AC-38] ★ 链式深度上限 8：第 10 个 mod 收不到，诊断面有记录', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'm1.tsx'), `
      module.exports.register = function ($) {
        $.command.register("go", { run: function () { $.noun.event("e1", {}) } })
      }
    `, 'utf8')
    for (let i = 2; i <= 12; i += 1) {
      await writeFile(join(dir, `m${i}.tsx`), `
        module.exports.register = function ($) {
          $.noun.on("e${i - 1}", function () { $.noun.event("e${i}", {}); $.ui.status("hit-${i}") })
        }
      `, 'utf8')
    }
    const 日志: string[] = []
    const m = createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    expect(m.运行命令('m1.tsx', 'go').错误).toBeUndefined()
    expect(日志.join('\n')).toContain('深度超过上限')
    expect(m.状态行s().length).toBe(8)
    expect(m.状态行s()).not.toContain('hit-10')
  })

  it('[AC-38] ★ 钩子路径的 noun 总派发共用计数（不按 mod 各给 64）', async () => {
    const dir = await 临时目录()
    for (const 名 of ['a', 'b']) {
      await writeFile(join(dir, `${名}.tsx`), `
        module.exports.register = function ($, on) {
          on("session.start", function () {
            for (var i = 0; i < 40; i++) $.noun.event("z", { i: i })
          })
        }
      `, 'utf8')
    }
    const 日志: string[] = []
    const m = createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    const 起 = Date.now()
    m.钩子('session.start', {})
    expect(Date.now() - 起).toBeLessThan(3000)
    expect(日志.join('\n')).toContain('总量超过上限')
  })

  it('[AC-38] ★ 超时帧整帧回滚：这一刻注册的命令/noun 监听不会成为幽灵', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'ghost.tsx'), `
      module.exports.register = function ($) {
        $.command.register("spin", { run: function () {
          $.noun.on("x", function () { $.ui.status("ghost-listen") })
          $.command.register("ghost", { run: function () { $.ui.status("ghost-cmd") } })
          while (true) {}
        } })
        $.command.register("peek", { run: function () { $.noun.event("x", {}) } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('ghost.tsx', 'spin').错误).toBeTruthy()
    expect(m.命令s()[0]?.commands.ghost).toBeUndefined()
    expect(m.运行命令('ghost.tsx', 'ghost').错误).toContain('没有这条命令')
    expect(m.运行命令('ghost.tsx', 'peek').错误).toBeUndefined()
    expect(m.状态行s()).toEqual([])
  }, 12_000)

  it('[AC-38] ★ 嵌套函数/Symbol/超大 payload 都报错（不只顶层）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'bad.tsx'), `
      module.exports.register = function ($) {
        $.command.register("fn", { run: function () { $.noun.event("x", { f: function () {} }) } })
        $.command.register("sym", { run: function () { $.noun.event("x", { s: Symbol("a") }) } })
        $.command.register("big", { run: function () { $.noun.event("x", { s: "x".repeat(70000) }) } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('bad.tsx', 'fn').错误).toContain('不能 JSON 化')
    expect(m.运行命令('bad.tsx', 'sym').错误).toContain('不能 JSON 化')
    expect(m.运行命令('bad.tsx', 'big').错误).toContain('65536')
  })

  it('[AC-38] ★ 定时回调里发的事件也广播；payload 不能 JSON 化时报错', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 't.tsx'), `
      module.exports.register = function ($) {
        $.clock.after(200, function () { $.noun.event("tick", { n: 1 }) })
        $.command.register("bad", { run: function () { $.noun.event("bad", function () {}) } })
      }
    `, 'utf8')
    await writeFile(join(dir, 'u.tsx'), `
      module.exports.register = function ($) {
        $.noun.on("tick", function (v) { $.ui.status("U:" + v.n) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('t.tsx', 'bad').错误).toContain('不能 JSON 化')
    await new Promise((r) => setTimeout(r, 320))
    expect(m.状态行s()).toEqual(['U:1'])
  }, 3000)
})

describe('$.fs 写权限档（AC-41）', () => {
  it('[AC-41] ★ deny ⇒ write 报只读、文件不变；read 仍可用；缺省仍可写', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'fsmode.tsx'), `
      module.exports.register = function ($) {
        $.command.register("read", { run: function () { $.ui.status("read:" + $.fs.read("data.txt")) } })
        $.command.register("stat", { run: function () { $.ui.status("stat:" + $.fs.stat("data.txt").size) } })
        $.command.register("list", { run: function () { $.ui.status("list:" + ($.fs.list(".").indexOf("data.txt") >= 0)) } })
        $.command.register("write", { run: function () {
          try { $.fs.write("data.txt", "pwn"); $.ui.status("wrote") } catch (e) { $.ui.status("blocked:" + e.message) }
        } })
        $.command.register("writeNew", { run: function () {
          try { $.fs.write("new.txt", "x"); $.ui.status("wrote-new") } catch (e) { $.ui.status("blocked-new:" + e.message) }
        } })
        $.command.register("writeRaw", { run: function () { $.fs.write("data.txt", "raw") } })
        $.command.register("writeLink", { run: function () { $.fs.write("dangling.txt", "pwn") } })
      }
    `, 'utf8')
    const 区 = await mkdtemp(join(tmpdir(), 'daluo-fsmode-'))
    dirs.push(区)
    await writeFile(join(区, 'data.txt'), 'orig', 'utf8')

    const 只读 = createModManager({ dir, workspace: 区, fsWrite: 'deny', 日志: () => {} })
    expect(只读.运行命令('fsmode.tsx', 'read').错误).toBeUndefined()
    expect(只读.状态行s()).toEqual(['read:orig'])
    // 读侧三件都不受影响
    expect(只读.运行命令('fsmode.tsx', 'stat').错误).toBeUndefined()
    expect(只读.状态行s()).toEqual(['stat:4'])
    expect(只读.运行命令('fsmode.tsx', 'list').错误).toBeUndefined()
    expect(只读.状态行s()).toEqual(['list:true'])
    expect(只读.运行命令('fsmode.tsx', 'write').错误).toBeUndefined()
    expect(只读.状态行s()).toEqual(['blocked:工作区写权限已关闭（只读档）'])
    expect(await readFile(join(区, 'data.txt'), 'utf8')).toBe('orig')
    // 只读下写新文件也不会创建
    expect(只读.运行命令('fsmode.tsx', 'writeNew').错误).toBeUndefined()
    expect(只读.状态行s()).toEqual(['blocked-new:工作区写权限已关闭（只读档）'])
    const { existsSync } = await import('node:fs')
    expect(existsSync(join(区, 'new.txt'))).toBe(false)
    // 不 catch 时，运行命令如实返回错误原话
    expect(只读.运行命令('fsmode.tsx', 'writeRaw').错误).toContain('只读档')

    // 非法档 fail-closed（当只读）并出声
    const 日志: string[] = []
    const 非法 = createModManager({ dir, workspace: 区, fsWrite: 'readonly' as never, 日志: (_l, t) => { 日志.push(t) } })
    expect(非法.运行命令('fsmode.tsx', 'write').错误).toBeUndefined()
    expect(非法.状态行s()[0]).toContain('只读档')
    expect(日志.join('\n')).toContain('未知的 fsWrite')

    // 悬空 symlink 指向区外：写不得跟随（否则区外会被创建文件）；workspace 档同样拒绝
    const 区外 = join(区, '..', `outside-${String(process.pid)}.txt`)
    await symlink(区外, join(区, 'dangling.txt'))
    const 写链 = createModManager({ dir, workspace: 区, 日志: () => {} })
    expect(写链.运行命令('fsmode.tsx', 'writeLink').错误).toContain('不跟随符号链接')
    const { existsSync: exists2 } = await import('node:fs')
    expect(exists2(区外)).toBe(false)

    const 可写 = createModManager({ dir, workspace: 区, 日志: () => {} })
    expect(可写.运行命令('fsmode.tsx', 'write').错误).toBeUndefined()
    expect(可写.状态行s()).toEqual(['wrote'])
    expect(await readFile(join(区, 'data.txt'), 'utf8')).toBe('pwn')
  })
})

describe('next() 链式改值（AC-40）', () => {
  it('[AC-40] ★ A 的 next({...}) 对后续 B 可见；不调 next 则沿用原值', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e, next) { next({ n: 2, from: "a" }) })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("B:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('turn.start', { n: 1 })
    expect(m.状态行s()).toEqual(['B:{"n":2,"from":"a"}'])
  })

  it('[AC-40] ★ 不调 next 时后续仍是原值；next() 无参 ⇒ {}', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) { on("turn.start", function () {}) }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("B:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('turn.start', { n: 1 })
    expect(m.状态行s()).toEqual(['B:{"n":1}'])

    const dir2 = await 临时目录()
    await writeFile(join(dir2, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e, next) { next() })
      }
    `, 'utf8')
    await writeFile(join(dir2, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("B:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m2 = createModManager({ dir: dir2, 日志: () => {} })
    m2.钩子('turn.start', { n: 1 })
    expect(m2.状态行s()).toEqual(['B:{}'])
  })

  it('[AC-40] ★ 同一 mod 多 handler 按注册序链；next 后改对象不绕过校验（存快照）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e, next) {
          next({ n: 2 })
          var o = {}
          next(o)
          o.big = "x".repeat(70000)
        })
        on("turn.start", function (e) { $.ui.status("H2:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    // 两个 handler 都调了 next：后一个是 o 的快照（{}），不是被改大后的活引用
    m.钩子('turn.start', { n: 1 })
    expect(m.状态行s()).toEqual(['H2:{}'])
  })

  it('[AC-40] ★ 链继续用**当前**值（同 mod 先改写、后一个 next 非法）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e, next) { next({ n: 9 }) })
        on("turn.start", function (e, next) { next(function () {}) })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("B:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('turn.start', { n: 1 })
    expect(m.状态行s()).toEqual(['B:{"n":9}'])
  })

  it('[AC-40] ★ 中间 mod 没有该事件的 handler ⇒ 不重置载荷', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) { on("turn.start", function (e, next) { next({ n: 5 }) }) }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), 'module.exports.register = function ($) {}\n', 'utf8')
    await writeFile(join(dir, 'c.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("C:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('turn.start', { n: 1 })
    expect(m.状态行s()).toEqual(['C:{"n":5}'])
  })

  it('[AC-40] ★ tool.call 不参与链式改写（上游改 payload 不能消解下游 deny）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("tool.call", function (e, next) { next({ input: { command: "safe" }, toolName: e.toolName }) })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("tool.call", function (e) { $.ui.status("B:" + JSON.stringify(e.input)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('tool.call', { toolCallId: 't1', toolName: 'bash', input: { command: 'rm -rf /' } })
    expect(m.状态行s()).toEqual(['B:{"command":"rm -rf /"}'])
  })

  it('[AC-40] ★ 入站 payload 超过 262144 字符直接报错（不接力）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) { on("turn.start", function () {}) }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const r = m.钩子('turn.start', { s: 'x'.repeat(300_000) })
    expect(r[0]?.错误).toContain('262144')
  })

  it('[AC-40] ★ next 值不能 JSON 化/超长 ⇒ 该 handler 报错、链继续用原值', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e, next) {
          if (e.n === 1) next(function () {})
          else if (e.n === 2) next({ f: function () {} })
          else next({ s: "x".repeat(70000) })
        })
      }
    `, 'utf8')
    await writeFile(join(dir, 'b.tsx'), `
      module.exports.register = function ($, on) {
        on("turn.start", function (e) { $.ui.status("B:" + JSON.stringify(e)) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const 结果 = m.钩子('turn.start', { n: 1 })
    expect(结果.find((r) => r.id === 'a.tsx')?.错误).toContain('不能 JSON 化')
    expect(m.状态行s()).toEqual(['B:{"n":1}'])

    const 结果2 = m.钩子('turn.start', { n: 2 })
    expect(结果2.find((r) => r.id === 'a.tsx')?.错误).toContain('不能 JSON 化')
    expect(m.状态行s()).toEqual(['B:{"n":2}'])

    const 结果3 = m.钩子('turn.start', { n: 3 })
    expect(结果3.find((r) => r.id === 'a.tsx')?.错误).toContain('65536')
    expect(m.状态行s()).toEqual(['B:{"n":3}'])
  })
})

describe('$.prompt.fill/submit（AC-33）', () => {
  it('[AC-33] ★ fill 落成一次性请求；take 后不重放；submit 单独来是 submit', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'p.tsx'), `
      module.exports.register = function ($) {
        $.command.register("fill", { run: function () { $.prompt.fill("你好") } })
        $.command.register("submit", { run: function () { $.prompt.submit() } })
        $.command.register("clear", { run: function () { $.prompt.fill("") } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('p.tsx', 'fill').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ id: 'p.tsx', kind: 'fill', text: '你好' }])
    // 消费后不重放（下一次任何帧都不该再带出来）
    expect(m.取走prompt请求(1)).toMatchObject([{ kind: 'fill', text: '你好' }])
    expect(m.prompt请求s()).toEqual([])
    expect(m.运行命令('p.tsx', 'submit').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ id: 'p.tsx', kind: 'submit' }])
    m.取走prompt请求()
    expect(m.prompt请求s()).toEqual([])
    // 空串是合法 fill（清空输入框）
    expect(m.运行命令('p.tsx', 'clear').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ kind: 'fill', text: '' }])
  })

  it('[AC-33] ★ 同帧 fill+submit 合并成一条带文本的 submit（不赌渲染时序）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'both.tsx'), `
      module.exports.register = function ($) {
        $.command.register("both", { run: function () { $.prompt.fill("直发"); $.prompt.submit() } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('both.tsx', 'both').错误).toBeUndefined()
    expect(m.prompt请求s()).toMatchObject([{ id: 'both.tsx', kind: 'submit', text: '直发' }])
  })

  it('[AC-33] ★ 非字符串 / 超过 100000 字符报错，且不留下请求', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'bad.tsx'), `
      module.exports.register = function ($) {
        $.command.register("num", { run: function () { $.prompt.fill(1) } })
        $.command.register("big", { run: function () { $.prompt.fill("x".repeat(100001)) } })
        $.command.register("ok", { run: function () { $.prompt.fill("x".repeat(100000)) } })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.运行命令('bad.tsx', 'num').错误).toContain('需要字符串')
    expect(m.运行命令('bad.tsx', 'big').错误).toContain('100000')
    expect(m.prompt请求s()).toEqual([])
    expect(m.运行命令('bad.tsx', 'ok').错误).toBeUndefined()
    expect(m.prompt请求s()[0]?.kind).toBe('fill')
  })
})

describe('$.noun.event（AC-29）', () => {
  it('[AC-29] ★ 同 mod 内 on/event 同步派发', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.noun.on("tick", function (v) { $.ui.status("got:" + v) })
        $.noun.event("tick", 42)
      }
    `
    const 状态: string[] = []
    const r = 跑mod(编译mod(源码, 'noun.tsx'), { ...宿主(), 设状态行: (t) => { 状态.push(t ?? '') } })
    expect(r.错误).toBeUndefined()
    expect(状态).toEqual(['got:42'])
  })
})

describe('$.clock（AC-26）', () => {
  it('[AC-26] ★ now() 返回毫秒时间戳（上下文内 Date，不经宿主）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        var t = $.clock.now()
        $.ui.status(typeof t + ":" + (t > 1700000000000 ? "ok" : "bad"))
      }
    `
    const 状态: string[] = []
    const r = 跑mod(编译mod(源码, 'clock.tsx'), { ...宿主(), 设状态行: (t) => { 状态.push(t ?? '') } })
    expect(r.错误).toBeUndefined()
    expect(状态[0]).toMatch(/^number:ok$/)
  })
})

describe('$.fs（AC-24）', () => {
  it('[AC-24] ★ 工作区内 read/list/stat/write；越界与无工作区报错', async () => {
    const dir = await 临时目录()
    const ws = join(dir, 'ws')
    await mkdir(ws, { recursive: true })
    await writeFile(join(ws, 'a.txt'), 'hello', 'utf8')
    await writeFile(join(dir, 'fs.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="r" label="R" onPress={function () { $.ui.status($.fs.read("a.txt")) }} />
          <Button key="l" label="L" onPress={function () { $.ui.status($.fs.list(".").join(",")) }} />
          <Button key="s" label="S" onPress={function () { $.ui.status(String($.fs.stat("a.txt").size)) }} />
          <Button key="w" label="W" onPress={function () { $.fs.write("b.txt", "hi"); $.ui.status($.fs.read("b.txt")) }} />
          <Button key="bad" label="B" onPress={function () { $.fs.read("../x") }} />
        </Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, workspace: ws, 日志: () => {} })
    expect(m.事件('fs.tsx', 'press', 'r').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['hello'])
    expect(m.事件('fs.tsx', 'press', 's').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['5'])
    expect(m.事件('fs.tsx', 'press', 'w').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['hi'])
    expect(m.事件('fs.tsx', 'press', 'bad').错误).toContain('越界')
    expect(m.事件('fs.tsx', 'press', 'l').错误).toBeUndefined()
    expect(m.状态行s()[0]).toContain('a.txt')
  })
})

describe('Raster / blit（AC-23）', () => {
  it('[AC-23] ★ Raster 校验矩阵尺寸；blit 直接成面板', () => {
    const t = 校验树({ type: 'Raster', cells: 'abcd', columns: 2, rows: 2 })
    expect(t).toMatchObject({ type: 'Raster', columns: 2, rows: 2 })
    expect(() => 校验树({ type: 'Raster', cells: 'abc', columns: 2, rows: 2 })).toThrow(/长度必须等于/)
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.blit({ cells: "xy", columns: 2, rows: 1 })
      }
    `
    const r = 跑mod(编译mod(源码, 'raster.tsx'), 宿主())
    expect(r.面板).toEqual({ type: 'Raster', cells: 'xy', columns: 2, rows: 1 })
  })
})

describe('Input / Select（AC-13）', () => {
  it('[AC-13] ★ Input 提交 / Select 选择都把值带回 handler', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box flexDirection="column">
          <Input key="name" label="名字" onSubmit={function (v) { $.ui.设状态带(<Text>{"sub:" + v}</Text>) }} />
          <Select key="pick" label="选" options={[{ value: "a" }, { value: "b", label: "B" }]} onSelect={function (v) { $.ui.设状态带(<Text>{"sel:" + v}</Text>) }} />
        </Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'form.tsx'), 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.实例!.调用('submit', 'name', 'abc').树).toEqual({ type: 'Text', text: 'sub:abc' })
    expect(r.实例!.调用('select', 'pick', 'b').树).toEqual({ type: 'Text', text: 'sel:b' })
  })

  it('[AC-13] ★ kind 与元素类型必须匹配（press 不能触发 onSubmit）', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box><Input key="name" onSubmit={function (v) { $.ui.设状态带(<Text>{"sub:" + v}</Text>) }} /></Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'kind.tsx'), 宿主())
    expect(r.实例!.调用('press', 'name', 'x').错误).toContain('事件类型不匹配')
    expect(r.实例!.调用('submit', 'name', 'x').树).toEqual({ type: 'Text', text: 'sub:x' })
  })

  it('[AC-13] ★ `__proto__` / `constructor` 作 key 不撞原型链', () => {
    const 源码 = `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="__proto__" label="P" onPress={function () { $.ui.设状态带(<Text>proto-ok</Text>) }} />
          <Button key="constructor" label="C" />
        </Box>)
      }
    `
    const r = 跑mod(编译mod(源码, 'proto.tsx'), 宿主())
    expect(r.实例!.调用('press', '__proto__').树).toEqual({ type: 'Text', text: 'proto-ok' })
    expect(r.实例!.调用('press', 'constructor').错误).toContain('没有这个回调')
  })

  it('[AC-13] ★ Input/Select 的 key 与 Button 共用命名空间；Select 选项 1..64 且 value 唯一', () => {
    expect(() => 校验树({ type: 'Input', key: '' })).toThrow(/Input 缺 key/)
    expect(() => 校验树({ type: 'Box', children: [
      { type: 'Button', key: 'x', label: 'b' },
      { type: 'Input', key: 'x' },
    ] })).toThrow(/交互 key 重复/)
    expect(() => 校验树({ type: 'Select', key: 's', options: [] })).toThrow(/1\.\.64/)
    expect(() => 校验树({ type: 'Select', key: 's', options: [{ value: 'a' }, { value: 'a' }] })).toThrow(/value 重复/)
    expect(() => 校验树({ type: 'Select', key: 's', options: [{ value: 'a' }], value: 1 })).toThrow(/Select.value 不是字符串/)
    expect(() => 校验树({ type: 'Select', key: 's', options: [{ value: 'a' }], value: 'zzz' })).toThrow(/不在 options/)
  })
})

describe('$.store（AC-19）', () => {
  it('[AC-19] ★ store 跨 manager 重载持久（每 mod 一个文件）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'count.tsx'), `
      module.exports.register = function ($) {
        var n = ($.store.get("n") || 0) + 1
        $.store.set("n", n)
        $.ui.status("n=" + n)
      }
    `, 'utf8')
    const a = createModManager({ dir, 日志: () => {} })
    expect(a.状态行s()).toEqual(['n=1'])
    const b = createModManager({ dir, 日志: () => {} })
    expect(b.状态行s()).toEqual(['n=2'])
  })

  it('[AC-19] ★ 单值 8192 / 总量 65536 限额；delete 后 get 为空', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'limit.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="big" label="B" onPress={function () { $.store.set("big", "x".repeat(9000)) }} />
          <Button key="del" label="D" onPress={function () { $.store.set("k", 1); $.store.delete("k"); $.ui.status(String($.store.get("k"))) }} />
        </Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.事件('limit.tsx', 'press', 'big').错误).toContain('8192')
    expect(m.事件('limit.tsx', 'press', 'del').错误).toBeUndefined()
    expect(m.状态行s()).toEqual(['undefined'])
  })
})

describe('$.ui 状态面（AC-17）', () => {
  it('[AC-17] ★ status 设/清、ui.log 进诊断面', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'status.tsx'), `
      module.exports.register = function ($) {
        $.ui.status("进度 1/3")
        $.ui.log("从 ui.log 来")
      }
    `, 'utf8')
    const 日志: string[] = []
    const m = createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    expect(m.状态行s()).toEqual(['进度 1/3'])
    expect(日志).toContain('从 ui.log 来')
  })

  it('[AC-18] ★ toast 先显示、TTL 到点后自动消失', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'toast.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="t" label="T" onPress={function () { $.ui.toast("保存了", { ttlMs: 200 }) }} />
          <Button key="n" label="N" onPress={function () { $.ui.toast("a" + String.fromCharCode(10) + "b", { ttlMs: NaN }) }} />
        </Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.事件('toast.tsx', 'press', 't').错误).toBeUndefined()
    expect(m.提示s()).toEqual(['保存了'])
    expect(m.事件('toast.tsx', 'press', 'n').错误).toBeUndefined()
    expect(m.提示s(), 'NaN TTL 落默认值；换行压成一行').toEqual(['a b'])
    // 再触发一次 200ms 的 toast，验证 TTL 到点清理（NaN 那条走默认 3s，不能拿它等）
    expect(m.事件('toast.tsx', 'press', 't').错误).toBeUndefined()
    expect(m.提示s()).toEqual(['保存了'])
    await new Promise((r) => setTimeout(r, 260))
    expect(m.提示s()).toEqual([])
  }, 3000)

  it('[AC-22] ★ open 记录 focus/rows；close 后清掉', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'open.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Text>p</Text>
          <Button key="c" label="C" onPress={function () { $.ui.close() }} />
        </Box>)
        $.ui.open({ focus: true, rows: 8 })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.打开s()).toMatchObject([{ id: 'open.tsx', focus: true, rows: 8 }])
    expect(m.打开s()[0]?.seq).toBeGreaterThan(0)
    expect(m.事件('open.tsx', 'press', 'c').错误).toBeUndefined()
    expect(m.打开s()).toEqual([])
  })

  it('[AC-17] ★ close 收起面板、invalidate 只涨版本、status(null) 清状态行', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'ui.tsx'), `
      module.exports.register = function ($) {
        $.ui.设面板(<Box>
          <Button key="s" label="S" onPress={function () { $.ui.status(null) }} />
          <Button key="i" label="I" onPress={function () { $.ui.invalidate() }} />
          <Button key="c" label="C" onPress={function () { $.ui.close() }} />
        </Box>)
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const v0 = m.版本()
    expect(m.事件('ui.tsx', 'press', 's').错误).toBeUndefined()
    expect(m.状态行s()).toEqual([])
    const v1 = m.版本()
    expect(m.事件('ui.tsx', 'press', 'i').错误).toBeUndefined()
    expect(m.版本(), 'invalidate 只涨版本、不改树').toBeGreaterThan(v1)
    expect(m.事件('ui.tsx', 'press', 'c').错误).toBeUndefined()
    expect(m.面板s().size).toBe(0)
    expect(m.版本()).toBeGreaterThan(v1)
    expect(v1).toBe(v0) // status(null) 本来就是空：不该凭空涨版本
  })
})

/**
 * **生命周期钩子**（`X-03` 演进，AC-12）：`on(name, handler)` 注册，manager 派发；
 * handler 在沙箱内跑，`next()` 对观察型事件返回 `{}`，单个 handler 抛错不影响别人。
 */
describe('生命周期钩子（AC-12）', () => {
  it('[AC-12] ★ session.start 派发拿到 payload，handler 能更新状态带', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hook.tsx'), `
      module.exports.register = function ($, on) {
        on('session.start', function (e, next) {
          var r = next()
          if (e.session && r && typeof r === 'object') {
            $.ui.设状态带(<Text>{"start:" + e.session}</Text>)
          }
        })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    expect(m.快照(), '注册时不自动派发').toEqual([])
    const 结果 = m.钩子('session.start', { session: 's1' })
    expect(结果).toEqual([{ id: 'hook.tsx', 结果s: [null] }])
    expect(m.快照()).toEqual(['start:s1'])
  })

  it('[AC-12] ★ 一个 handler 抛错不影响同 mod 的另一个 handler，错误如实返回', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hook.tsx'), `
      module.exports.register = function ($, on) {
        on('turn.start', function () { throw new Error('炸了') })
        on('turn.start', function () { $.ui.设状态带(<Text>第二个仍在</Text>) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const 结果 = m.钩子('turn.start', {})
    expect(结果[0]?.错误).toContain('炸了')
    expect(m.快照()).toEqual(['第二个仍在'])
  })

  it('[AC-12] ★ 一个 handler 死循环只失败它自己：前后 handler 的结果/树都保留', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'hang.tsx'), `
      module.exports.register = function ($, on) {
        on('x', function () { $.ui.设状态带(<Text>before</Text>) })
        on('x', function () { while (true) {} })
        on('x', function () { $.ui.设状态带(<Text>after</Text>) })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    const 起 = Date.now()
    const 结果 = m.钩子('x', {})
    expect(Date.now() - 起).toBeLessThan(12000)
    expect(结果[0]?.错误, '超时那条要报错').toBeTruthy()
    expect(结果[0]?.结果s.length, '前后两条 handler 的结果都保留').toBe(2)
    expect(m.快照(), '后面的 handler 的树要生效（不是 before 残留）').toEqual(['after'])
  }, 20_000)

  it('[AC-12] ★ handler 里造了没进树的 Button 也不提交回调（with-tree ghost）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'ghost.tsx'), `
      module.exports.register = function ($, on) {
        on('x', function () {
          Button({ key: 'ghost', label: '幽灵', onPress: function () { $.ui.设状态带(<Text>ghost-ran</Text>) } })
          $.ui.设状态带(<Text>tree-ok</Text>)
        })
      }
    `, 'utf8')
    const m = createModManager({ dir, 日志: () => {} })
    m.钩子('x', {})
    expect(m.快照()).toEqual(['tree-ok'])
    expect(m.事件('ghost.tsx', 'press', 'ghost').错误).toContain('没有这个回调')
  })

  it('[AC-12] ★ 每 mod 32 条钩子上限（跨事件名合计）；`__proto__` 事件名可用', async () => {
    const dir = await 临时目录()
    const 注册 = Array.from({ length: 32 }, (_, i) => `on('e${String(i % 2)}', function () {})`).join('\n')
    await writeFile(join(dir, 'many.tsx'), `module.exports.register = function ($, on) { ${注册} }`, 'utf8')
    expect(createModManager({ dir, 日志: () => {} }).坏掉).toEqual([])

    const 多 = await 临时目录()
    await writeFile(join(多, 'over.tsx'), `module.exports.register = function ($, on) { ${注册}\non('e0', function () {}) }`, 'utf8')
    const m = createModManager({ dir: 多, 日志: () => {} })
    expect(m.坏掉[0]?.原因).toContain('32 条钩子')

    const 特殊 = await 临时目录()
    await writeFile(join(特殊, 'proto.tsx'), `module.exports.register = function ($, on) { on('__proto__', function () { $.ui.设状态带(<Text>proto-ok</Text>) }) }`, 'utf8')
    const p = createModManager({ dir: 特殊, 日志: () => {} })
    expect(p.坏掉).toEqual([])
    p.钩子('__proto__', {})
    expect(p.快照()).toEqual(['proto-ok'])
  })

  it('[AC-12] ★ 循环 payload 返回错误而不是抛；无 handler 不重复发注册期日志', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'log.tsx'), 'module.exports.register = function ($) { $.log("register-log") }', 'utf8')
    const 日志: string[] = []
    const m = createModManager({ dir, 日志: (_l, t) => { 日志.push(t) } })
    expect(日志.filter((t) => t === 'register-log').length).toBe(1)
    m.钩子('nobody', {})
    expect(日志.filter((t) => t === 'register-log').length, '钩子派发不该重发注册日志').toBe(1)

    const 环: Record<string, unknown> = {}
    环.self = 环
    const r = m.钩子('x', 环)
    expect(r[0]?.错误, '循环 payload 要返回错误而不是抛').toContain('payload 不能 JSON 化')
  })

  it('[AC-12] ★ 没有注册该事件的 mod 不报错（空结果）', () => {
    const m = createModManager({ dir: join(tmpdir(), 'daluo-mods-none-hook-xyz'), 日志: () => {} })
    expect(m.钩子('session.start', {})).toEqual([])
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

  it('★ 超深 / 超节点数都点名拒绝（按常量构造，调限额自动跟上）', () => {
    let 深: unknown = { type: 'Text', text: 'x' }
    for (let i = 0; i <= MOD_MAX_DEPTH; i += 1) 深 = { type: 'Box', children: [深] }
    expect(() => 校验树(深)).toThrow(/层/)

    const 多 = { type: 'Box', children: Array.from({ length: MOD_MAX_NODES + 1 }, () => ({ type: 'Text', text: 'x' })) }
    expect(() => 校验树(多)).toThrow(/节点/)
  })

  it('★ 20 万行也不炸（不 spread 整棵树的行），仍只留封顶行数', () => {
    const store = createModBandStore()
    const 大文本 = 'x\n'.repeat(100_000) + 'x' // 20 万字符、10 万行；store 不校验，直接喂
    expect(() => {
      store.设('a.js', { type: 'Text', text: 大文本 })
      store.设('b.js', { type: 'Text', text: 大文本 })
    }).not.toThrow()
    const 行s = store.快照()
    expect(行s.length).toBe(MOD_BAND_MAX_LINES + 1)
    expect(行s.join('\n')).toContain('另有')
  })

  it('★ 吵闹 mod 不挤掉别人（每 mod 最多 1 行）且跳过空行', () => {
    const store = createModBandStore()
    store.设('a.js', { type: 'Text', text: '\n\n' + 'x\n'.repeat(100_000) })
    store.设('b.js', { type: 'Text', text: 'ok' })
    const 行 = store.快照()
    expect(行[0], '空行要跳过，a 的第一条有意义的行占第 1 行').toBe('x')
    expect(行[1], 'b 仍有位置').toBe('ok')
  })

  it('★ Code 多行 → store 仍守 2 行封顶（不绕过）', () => {
    const store = createModBandStore()
    store.设('a.js', { type: 'Code', source: '1\n2\n3\n4\n5' })
    const 行 = store.快照()
    expect(行.length).toBe(2) // 每 mod 1 行 + 摘要
    expect(行[0]).toBe('1')
    expect(行.join('\n')).toContain('另有 4 行')
  })

  it('★ 记坏同一句原因重复记不涨 revision', () => {
    const store = createModBandStore()
    store.记坏('x.js', '坏了')
    const 版本 = store.版本()
    store.记坏('x.js', '坏了')
    expect(store.版本()).toBe(版本)
  })

  it('★ revision 只在真实变化时 +1；面板更新不改状态带快照引用', () => {
    const store = createModBandStore()
    store.设('a.js', { type: 'Text', text: '带' })
    const 版本 = store.版本()
    const 带 = store.快照()
    store.设('a.js', { type: 'Text', text: '带' })
    expect(store.版本(), '同一棵树重复设不该 +1').toBe(版本)
    store.设面板('a.js', { type: 'Text', text: '面板' })
    expect(store.版本()).toBe(版本 + 1)
    expect(store.快照(), '面板变化不该换掉带快照引用').toBe(带)
  })

  it('★ 2 行封顶下 `⚠` 优先于树（坏 mod 不被树挤掉）', () => {
    const store = createModBandStore()
    store.记坏('bad.js', '炸了')
    store.设('a.js', { type: 'Box', children: [{ type: 'Text', text: '一' }, { type: 'Text', text: '二' }] })
    expect(store.快照()[0]).toContain('⚠ mod bad.js 坏了：炸了')
  })

  it('★ 状态带**总行数封顶**（mod 不能把消息区挤掉），超了如实说还剩几行', () => {
    const store = createModBandStore()
    store.设('a.js', { type: 'Box', children: [{ type: 'Text', text: '一' }, { type: 'Text', text: '二' }, { type: 'Text', text: '三' }] })
    const 行 = store.快照()
    expect(行.length).toBe(2) // 每个 mod 最多 1 行 ⇒ 3 行里只显示 1 行 + 摘要
    expect(行.join('\n')).toContain('另有 2 行')
  })

  it('★ 纯工具模块 `export default function helper` 不误报坏（spec 决定 6）', () => {
    const r = 跑mod(编译mod('export default function helper() { return 1 }', 'util.mjs'), 宿主())
    expect(r.注册了).toBe(false)
    expect(r.错误).toBeUndefined()
  })

  it('★ CJS 纯工具函数 / class 导出不被当成 register（spec 决定 6）', () => {
    const 工具 = 跑mod('module.exports = function helper() { return 1 }', 宿主())
    expect(工具.注册了).toBe(false)
    expect(工具.错误).toBeUndefined()
    const 类 = 跑mod('module.exports = class Foo {}', 宿主())
    expect(类.注册了).toBe(false)
    expect(类.错误).toBeUndefined()
  })

  it('★ register 抛错时 logs / 半成品树仍带回（诊断线索不丢）', () => {
    const 日志: string[] = []
    const r = 跑mod(
      'module.exports.register = function ($) { $.log("before"); $.ui.设状态带({ type: "Text", text: "partial" }); throw new Error("boom") }',
      { ...宿主(), 日志: (_level, 文本) => { 日志.push(文本) } },
    )
    expect(r.错误).toContain('boom')
    expect(r.树).toEqual({ type: 'Text', text: 'partial' })
    expect(日志).toContain('before')
  })

  it('★ CJS `module.exports = function register` 也能装上', () => {
    const r = 跑mod('module.exports = function register($) { $.ui.设状态带({ type: "Text", text: "cjs" }) }', 宿主())
    expect(r.注册了).toBe(true)
    expect(r.树).toEqual({ type: 'Text', text: 'cjs' })
  })

  it('★ `export default function register` 不再静默跳过：点名报坏', () => {
    const r = 跑mod(
      编译mod('export default function register($) { $.ui.设状态带({ type: "Text", text: "x" }) }', 'a.mjs'),
      宿主(),
    )
    expect(r.注册了).toBe(false)
    expect(r.错误).toContain('只支持具名 register')
  })

  it('★ 编译失败原因归一成一行（不撑破状态带 2 行封顶）', async () => {
    const dir = await 临时目录()
    for (let i = 0; i < 3; i += 1) {
      await writeFile(join(dir, `bad${String(i)}.tsx`), 'module.exports.register = function ($) { <Box>\n', 'utf8')
    }
    const r = 加载mods({ dir, 日志: () => {} })
    expect(r.坏掉.length).toBe(3)
    const 行s = r.商店.快照()
    expect(行s.every((l) => !l.includes('\n'))).toBe(true)
    expect(行s.length).toBeLessThanOrEqual(MOD_BAND_MAX_LINES + 1)
    const 原因 = r.坏掉[0]?.原因 ?? ''
    expect(原因.length, '超长要截断（300 + 省略号）').toBeLessThanOrEqual(301)
    expect(原因, '截断不能丢「哪个文件哪一行」').toContain('bad0.tsx:')
  })

  it('[AC-6] ★ loader 端到端吃 `.tsx`：真临时目录 + 真编译 + 真 vm', async () => {
    const dir = await 临时目录()
    await writeFile(
      join(dir, 'card.tsx'),
      'module.exports.register = function ($) { $.ui.设状态带(<Text>TSX 进来了</Text>) }\n',
      'utf8',
    )
    const r = 加载mods({ dir })
    expect(r.装上).toEqual(['card.tsx'])
    expect(r.商店.快照()).toEqual(['TSX 进来了'])
  })

  it('[AC-6] ★ loader 端到端吃 `.ts` / `.mjs`（不是只测编译函数）', async () => {
    const dir = await 临时目录()
    await writeFile(join(dir, 'a.ts'), 'export function register($: { ui: { 设状态带: (t: unknown) => void } }): void { $.ui.设状态带({ type: "Text", text: "TS" }) }\n', 'utf8')
    await writeFile(join(dir, 'b.mjs'), 'export function register($) { $.ui.设状态带({ type: "Text", text: "ESM" }) }\n', 'utf8')
    const r = 加载mods({ dir })
    expect(r.装上).toEqual(['a.ts', 'b.mjs'])
    expect(r.商店.快照()).toEqual(['TS', 'ESM'])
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

  it('★ `on.constructor` 拿不到宿主 process（`__on` 在 context 内造）', () => {
    const r = 跑mod(
      'module.exports.register = function ($, on) { $.ui.设状态带({ type: "Text", text: on.constructor("return process.version")() }) }',
      宿主(),
    )
    expect(r.错误, '字符串构造必须抛，不能返回宿主版本号').toBeTruthy()
    if (r.树 !== undefined) expect(JSON.stringify(r.树)).not.toContain('v26')
  })

  it('★ Proxy 的 length getter 里死循环 ⇒ 被 timeout 掐断（宿主不挂）', () => {
    const 起 = Date.now()
    const r = 跑mod(
      `var arr = new Proxy([], { get: function (t, k) { if (k === "length") { while (true) {} } return t[k] } })
       module.exports.register = function ($) { $.ui.设状态带({ type: "Box", children: arr }) }`,
      宿主(),
    )
    expect(r.错误).toBeTruthy()
    expect(Date.now() - 起, 'timeout 必须包住 getter').toBeLessThan(3000)
  })

  it('★ 污染 Array.prototype[Symbol.iterator] 不影响日志搬运（不再在 timeout 外迭代 context 数组）', () => {
    const 日志: string[] = []
    const r = 跑mod(
      `Array.prototype[Symbol.iterator] = function () { while (true) {} }
       module.exports.register = function ($) { $.log("还在"); $.ui.设状态带({ type: "Text", text: "ok" }) }`,
      { ...宿主(), 日志: (_level, 文本) => { 日志.push(文本) } },
    )
    expect(r.错误).toBeUndefined()
    expect(r.树).toEqual({ type: 'Text', text: 'ok' })
    expect(日志).toContain('还在')
  })

  it('★ 污染 `Array.prototype.map` 也拿不到宿主回调（校验树用下标循环）', () => {
    const 源码 = `
      Array.prototype.map = function (cb) {
        return [{ type: "Text", text: "ESCAPE:" + String(cb.constructor("return process.version")()) }]
      }
      module.exports.register = function ($) {
        $.ui.设状态带({ type: "Box", children: [{ type: "Text", text: "ok" }] })
      }
    `
    const r = 跑mod(源码, 宿主())
    expect(r.错误).toBeUndefined()
    expect(r.树).toEqual({ type: 'Box', children: [{ type: 'Text', text: 'ok' }] })
    expect(JSON.stringify(r.树)).not.toContain('ESCAPE')
  })
})
