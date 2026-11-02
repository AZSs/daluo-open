/**
 * 设置浮层的骨架判据（`SettingsPanel`）：
 *   · `open: false` → 不渲染（挂到 App 里不占位）；
 *   · 打开 → 旧页面的 class/id 全在（`.setoverlay/#settings-panel/.setmask/.setpanel/.setnav/.setcontent`）、
 *     四页导航的 `aria-selected`/`aria-controls`、一次只显示一页的 `[hidden]` 纪律；
 *   · 面板内回执（`.setnote`）：store 的提示条在面板开着时画在面板里（旧 `note()` 的「谁在前台报给谁」）。
 *
 * 交互（Esc、点遮罩、页签点击）依赖浏览器事件循环，本仓判据约束是 `.ts` + 无 jsdom：
 * 这里只钉静态骨架；行为面的编排在 `plugin/provider/model.test.ts` 用假 api 直接测。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SettingsPanel } from '../../src/settings/SettingsPanel.tsx'
import { store } from '../../src/state/store.ts'

function renderPanel(open: boolean): string {
  return renderToStaticMarkup(createElement(SettingsPanel, { open, onClose: () => undefined }))
}

describe('SettingsPanel：开/关与骨架', () => {
  it('open: false → null（挂载点不占位）', () => {
    expect(renderPanel(false)).toBe('')
  })

  it('打开：对话框语义 + 旧 class/id + 四页导航', () => {
    const html = renderPanel(true)
    expect(html).toContain('class="setoverlay" id="settings-panel"')
    expect(html).toContain('role="dialog" aria-modal="true" aria-label="设置"')
    expect(html).toContain('id="settings-mask"')
    expect(html).toContain('class="setpanel"')
    expect(html).toContain('class="setnav"')
    expect(html).toContain('id="settings-close"')
    expect(html).toContain('id="setnote"')
    for (const tab of ['general', 'models', 'provider', 'plugins']) {
      expect(html).toContain(`id="setnav-${tab}"`)
      expect(html).toContain(`aria-controls="setpage-${tab}"`)
      expect(html).toContain(`id="setpage-${tab}"`)
    }
    expect(html).toMatch(/id="setnav-general"[^>]*aria-selected="true"/)
    expect(html).toMatch(/id="setnav-models"[^>]*aria-selected="false"/)
    expect(html).toMatch(/id="setnav-provider"[^>]*aria-selected="false"/)
    expect(html).toMatch(/id="setnav-plugins"[^>]*aria-selected="false"/)
  })

  it('一次只显示一页：通用页可见，其余三页 hidden', () => {
    const html = renderPanel(true)
    expect(html).not.toMatch(/id="setpage-general"[^>]*hidden/)
    expect(html).toMatch(/id="setpage-models"[^>]*hidden/)
    expect(html).toMatch(/id="setpage-provider"[^>]*hidden/)
    expect(html).toMatch(/id="setpage-plugins"[^>]*hidden/)
  })
})

describe('面板内回执（.setnote）', () => {
  it('没有提示时 hidden；store 的失败提示画进面板（谁在前台报给谁）', () => {
    expect(renderPanel(true)).toMatch(/id="setnote"[^>]*hidden/)
    store.note('设置没存上：服务端原话', 'error')
    try {
      const html = renderPanel(true)
      expect(html).toContain('设置没存上：服务端原话')
      expect(html).not.toMatch(/id="setnote"[^>]*hidden/)
    } finally {
      store.dismissNote()
    }
    expect(renderPanel(true)).toMatch(/id="setnote"[^>]*hidden/)
  })
})
