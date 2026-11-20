import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  TOKEN映射,
  作用域选择器,
  作用域规则,
  拆选择器,
  拆分规则,
  解析token规则,
  解析值,
  读清单,
  转换皮肤,
  格式化报告,
  type SkinManifest,
} from '../../../../scripts/convert-dsh-skin.ts'

/**
 * dsh 皮肤 → 大罗主题（L1 token）转换器（`spec/dsh-plugin-adaptation.md` B 类第一笔）。
 * 判据钉四件：① 只吸收显式映射表里的 token（**不猜**，其余进未映射报告）；
 * ② `var(--dsw-…)` 引用要解析掉（含 `--dsw-skin-scrim` → 0 / 回退值 / 解不出时标缺）；
 * ③ light / dark 分开产出（`:root` vs `[data-theme="dark"]`）；④ 非 token 规则丢弃并计数。
 */

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

const 清单: SkinManifest = {
  id: 'test-skin',
  name: '测试皮肤',
  version: '1.0.0',
  stylesheet: 'skin.css',
  hasPatches: true,
  backgroundMedia: false,
  hooks: false,
}

const CSS = `
:root {
  --dsw-alias-bg-base: #f6f6f7;
  --dsw-alias-label-primary: #1d2539;
  --dsw-alias-brand-primary: var(--dsw-alias-primary, #4a5fa8);
  --dsw-alias-border-l1: var(--dsw-skin-tint);
  --dsw-skin-tint: #2c3a73;
  --dsw-alias-bg-layer-1: rgba(243, 245, 251, calc(1 - var(--dsw-skin-scrim, 0) * .5));
  --dsw-some-unknown-token: #abc;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #101624;
  --dsw-alias-label-primary: #dbe2f2;
}
.some-l2-selector { color: red; }
`

describe('解析与值替换', () => {
  it('解析 token 规则：只收 --dsw-*，按 selector 分组', () => {
    const 规则 = 解析token规则(CSS)
    expect(规则.map((条) => 条.selector)).toEqual([':root', 'body[data-ds-dark-theme]', '.some-l2-selector'])
    expect(规则[0]!.tokens['--dsw-alias-bg-base']).toBe('#f6f6f7')
    expect(规则[2]!.tokens).toEqual({})
  })

  it('解析值：引用替换、scrim→0、回退值兜底、解不出标 unresolved', () => {
    const tokens = { '--dsw-a': '#111', '--dsw-b': 'var(--dsw-a)' }
    expect(解析值('var(--dsw-a)', tokens)).toEqual({ value: '#111', unresolved: false })
    expect(解析值('var(--dsw-b)', tokens)).toEqual({ value: '#111', unresolved: false })
    // scrim 默认**保留引用**（由产出 CSS 定义 `--dsw-skin-scrim`）；显式 keepScrim=false 时才替换成 0
    expect(解析值('rgba(1,2,3,calc(1 - var(--dsw-skin-scrim, 0) * .5))', tokens).value).toBe('rgba(1,2,3,calc(1 - var(--dsw-skin-scrim, 0) * .5))')
    expect(解析值('rgba(1,2,3,calc(1 - var(--dsw-skin-scrim, 0) * .5))', tokens, 0, false).value).toBe('rgba(1,2,3,calc(1 - 0 * .5))')
    expect(解析值('var(--dsw-missing, #fff)', tokens)).toEqual({ value: '#fff', unresolved: false })
    expect(解析值('var(--dsw-missing)', tokens).unresolved).toBe(true)
  })
})

describe('转换', () => {
  it('★ 只吸收映射表里的 token；light/dark 分开；未映射进报告；非 token 规则计数', () => {
    const { report, css } = 转换皮肤({ manifest: 清单, css: CSS, 源目录: '/skin' })
    // 显式映射表里的都进了（本 CSS 出现 4 个）
    expect(report.映射.map((项) => 项.大罗).sort()).toEqual(['--accent', '--bg', '--border', '--panel', '--text'].sort())
    expect(report.未映射).toContain('--dsw-some-unknown-token')
    expect(report.未映射).toContain('--dsw-skin-tint')
    // 这份 CSS 只在 dark 里声明了 bg-base/label-primary ⇒ 其余映射项「dark 缺值」如实记，不补猜
    expect(report.缺值.map((项) => 项.大罗).sort()).toEqual(['--accent', '--border', '--panel'])
    // L2 规则保留并作用域到 html[data-dsh-skin]（不再丢弃）
    expect(report.作用域规则).toBeGreaterThanOrEqual(1)
    expect(report.拒绝规则).toBe(0)
    expect(report.说明.join('\n')).toContain('patches.css')

    // light：--bg 是 #f6f6f7；--panel 里的 scrim 引用被解析成 0
    expect(css).toContain(':root {')
    expect(css).toContain('--bg: #f6f6f7;')
    expect(css).toContain('--panel: rgba(243, 245, 251, calc(1 - var(--dsw-skin-scrim, 0) * .5));')
    // 没有背景媒体 ⇒ scrim 0（面板不透明）；有背景时才是 1
    expect(css).toContain('--dsw-skin-scrim: 0;')
    // dark 段在 [data-theme="dark"] 下；且 --bg 用 dark 的值
    expect(css).toContain('[data-theme="dark"] {')
    expect(css).toContain('--bg: #101624;')
    // 不猜：未知 token 不出现在输出里
    expect(css).not.toContain('--abc')
    expect(css).not.toContain('--dsw-some-unknown-token:')
  })

  it('★ 有 backgroundMedia ⇒ sidecar 带背景详情、CSS 里 scrim=1（面板半透明）；没有 ⇒ null/0', () => {
    const 带背景 = 转换皮肤({
      manifest: { ...清单, backgroundMedia: true, background: { light: { type: 'image', src: 'assets/x.jpg' } } },
      css: ':root { --dsw-alias-bg-base: #fff; }',
      源目录: '/skin',
    })
    expect(带背景.theme.backgroundMedia).toEqual({ light: { type: 'image', src: 'assets/x.jpg' } })
    expect(带背景.css).toContain('--dsw-skin-scrim: 1;')
    expect(带背景.report.说明.join('\n')).toContain('backgroundMedia')

    const 无背景 = 转换皮肤({ manifest: 清单, css: ':root { --dsw-alias-bg-base: #fff; }', 源目录: '/skin' })
    expect(无背景.theme.backgroundMedia).toBeNull()
    expect(无背景.css).toContain('--dsw-skin-scrim: 0;')
  })

  it('缺 light 值 / dark 值如实进「缺值」，不补猜默认色', () => {
    const 只有亮 = ':root { --dsw-alias-bg-base: #fff; }\n'
    const { report, css } = 转换皮肤({ manifest: 清单, css: 只有亮, 源目录: '/skin' })
    expect(report.缺值).toEqual([{ 大罗: '--bg', 模式: 'dark' }])
    expect(css).not.toContain('[data-theme="dark"]')
    expect(格式化报告(report)).toContain('缺值')
  })

  it('映射表本身：同一大罗 token 允许多个 dsh 来源（靠前的赢）', () => {
    expect(TOKEN映射['--dsw-alias-bg-layer-2']).toBe('--panel-2')
    expect(TOKEN映射['--dsw-alias-bg-layer-3']).toBe('--panel-2')
    expect(TOKEN映射['--dsw-alias-label-primary']).toBe('--text')
  })
})

describe('L2/L3：作用域与安全管线', () => {
  it('选择器拆分（括号感知）与作用域前缀', () => {
    expect(拆选择器('a:not(.x, .y), [role="dialog"], ::selection')).toEqual(['a:not(.x, .y)', '[role="dialog"]', '::selection'])
    expect(作用域选择器(':root', 's1')).toBe('html[data-dsh-skin="s1"]')
    expect(作用域选择器('body::-webkit-scrollbar', 's1')).toBe('html[data-dsh-skin="s1"] body::-webkit-scrollbar')
    expect(作用域选择器('html[data-dsh-skin="s1"] a', 's1')).toBe('html[data-dsh-skin="s1"] a')
  })

  it('★ 非 token 规则保留并作用域；parent 内的 var(--dsw) 改写成大罗 token（认不出的进报告）', () => {
    const css = ':root { --dsw-alias-bg-base: #fff; }\n[data-dsh-part="dialog"] { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-nope, red); }\n'
    const { report, css: 出 } = 转换皮肤({ manifest: 清单, css, 源目录: '/skin' })
    expect(出).toContain('html[data-dsh-skin="test-skin"] [data-dsh-part="dialog"]')
    expect(出).toContain('var(--panel)')
    expect(出).toContain('color: red') // 回退值兜底
    expect(report.未解析引用).toContain('--dsw-nope')
  })

  it('@import / 外部 URL 被安全管线拒绝并计数；@media 递归作用域', () => {
    const css = [
      '@import url("https://evil.test/x.css");',
      'a { color: red; background: url(https://evil.test/a.png); }',
      '@media (prefers-reduced-motion: reduce) { a { transition: none; } }',
    ].join('\n')
    const { report, css: 出 } = 转换皮肤({ manifest: 清单, css, 源目录: '/skin' })
    expect(report.拒绝规则).toBeGreaterThanOrEqual(2)
    expect(出).not.toContain('evil.test')
    expect(出).toContain('@media (prefers-reduced-motion: reduce)')
    expect(出).toContain('html[data-dsh-skin="test-skin"] a { transition: none; }')
  })

  it('patches.css（L3）拼进输出并同样作用域', () => {
    const { report, css: 出 } = 转换皮肤({
      manifest: { ...清单, hasPatches: true, patches: 'patches.css' },
      css: ':root { --dsw-alias-bg-base: #fff; }',
      patchesCss: '[id="root"] { color: var(--dsw-alias-label-primary); }',
      源目录: '/skin',
    })
    expect(出).toContain('html[data-dsh-skin="test-skin"] [id="root"]')
    expect(出).toContain('var(--text)')
    expect(report.作用域规则).toBeGreaterThanOrEqual(1)
  })

  it('拆分规则：能处理 @media 嵌套块与注释', () => {
    const 规则 = 拆分规则('/* c */\n@media (min-width: 1px) { a { color: red; } }\nb { color: blue; }')
    expect(规则.map((条) => 条.prelude)).toEqual(['@media (min-width: 1px)', 'b'])
    expect(规则[0]!.body).toContain('a { color: red; }')
  })
})

describe('读清单（fail loud）', () => {
  it('合法清单：解出 id/name/stylesheet 与 patches/assets/hooks 标记；坏清单逐类报错', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-skin-'))
    dirs.push(dir)
    await writeFile(join(dir, 'skin.json'), JSON.stringify({
      id: 'demo', name: '示例', version: '0.1.0',
      contributes: { stylesheet: 'skin.css', patches: 'patches.css', backgroundMedia: { dark: {} } },
      facets: { client: { entry: 'hooks.mjs' } },
    }))
    expect(读清单(dir)).toMatchObject({ id: 'demo', name: '示例', stylesheet: 'skin.css', hasPatches: true, backgroundMedia: true, hooks: true })

    const 空 = await mkdtemp(join(tmpdir(), 'daluo-skin-'))
    dirs.push(空)
    await expect(async () => 读清单(空)).rejects.toThrow(/没有 skin.json/)

    await writeFile(join(空, 'skin.json'), 'not json')
    await expect(async () => 读清单(空)).rejects.toThrow(/不是合法 JSON/)

    await writeFile(join(空, 'skin.json'), JSON.stringify({ id: 'x' }))
    await expect(async () => 读清单(空)).rejects.toThrow(/缺 id \/ name/)
  })
})
