import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Composer, 执行环境菜单 } from '../src/components/Composer.tsx'

describe('输入卡三个控件：本机 / 权限档 / 模型 都可点', () => {
  it('★ 三者都是真 button，不是静态文本', () => {
    const html = renderToStaticMarkup(createElement(Composer, {
      value: '',
      onChange: () => undefined,
      onSend: () => undefined,
      contextLabel: '3%',
      profile: undefined,
      onProfile: () => undefined,
    }))
    expect(html).toMatch(/<button[^>]*class="foot-env"[^>]*>/)
    expect(html).toMatch(/<button[^>]*class="model-chip profile-chip"[^>]*>/)
    expect(html).toMatch(/<button[^>]*class="model-chip"[^>]*title="选择模型"/)
    expect(html).toContain('缺省档')
    expect(html).toContain('本机')
  })

  it('★ 本机点开的是执行环境菜单：本地可用、远端明确未支持', () => {
    const html = renderToStaticMarkup(createElement(执行环境菜单))
    expect(html).toContain('aria-label="执行环境"')
    expect(html).toContain('本地机')
    expect(html).toContain('远端执行')
    expect(html).toContain('未支持')
  })

  it('★ 接线：三个按钮各自切换自己的菜单，打开一个会关掉另外两个', () => {
    const src = readFileSync(new URL('../src/components/Composer.tsx', import.meta.url), 'utf8')
    expect(src).toContain('const [envMenu, setEnvMenu] = useState(false)')
    expect(src).toContain('用外点与Esc关闭({ 打开: envMenu, 关闭: 关环境菜单, 容器: envWrap })')
    expect(src).toContain('setEnvMenu((open) => !open)')
    expect(src).toContain('setProfileMenu((open) => !open)')
    expect(src).toContain('setModelMenu((open) => !open)')
    // 打开任一菜单时另外两个必须关闭，否则三层会叠在一起
    expect(src.match(/setEnvMenu\(false\)/g)?.length).toBeGreaterThanOrEqual(2)
    expect(src.match(/setProfileMenu\(false\)/g)?.length).toBeGreaterThanOrEqual(2)
    expect(src.match(/setModelMenu\(false\)/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('★ 底栏不能再 overflow:hidden（会把三个绝对定位弹层整块裁掉）', () => {
    const css = readFileSync(new URL('../src/styles/app-shell.css', import.meta.url), 'utf8')
    const 起 = css.indexOf('  .composer-foot {\n')
    const 止 = css.indexOf('  .foot-env {', 起)
    expect(起).toBeGreaterThan(0)
    expect(止).toBeGreaterThan(起)
    const 块 = css.slice(起, 止)
    expect(块).toContain('overflow: visible')
    expect(块).not.toContain('overflow: hidden')
  })
})
