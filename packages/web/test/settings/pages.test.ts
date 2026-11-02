/**
 * 四个设置页的**真输出**判据（`renderToStaticMarkup`，不需要 jsdom）：
 * class/id 沿用旧页面、分段控件的 `aria-pressed` 跟随偏好、三种插件控件的值与禁用态、
 * 提供方凭证话术与目录失败如实显示、空态。
 *
 * 交互（点击/键盘）不在这一层测：本仓约束是 `.ts` + 无 jsdom，交互逻辑拆到纯函数/编排层
 * 直接单测（见 `plugin.test.ts` / `provider.test.ts` / `model.test.ts`）。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ModelGroup, PluginUiRow, Prefs } from '../../src/lib/types.ts'
import { GeneralPage } from '../../src/settings/GeneralPage.tsx'
import { ModelsPage } from '../../src/settings/ModelsPage.tsx'
import { PluginsPage } from '../../src/settings/PluginsPage.tsx'
import { ProviderPage } from '../../src/settings/ProviderPage.tsx'
import type { ProviderCatalog } from '../../src/settings/provider.ts'
import { fakeCatalog, fakeModelGroups, fakePluginRows } from './fixtures.ts'

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}

const 偏好: Prefs = {
  theme: 'light',
  fontSize: 14,
  scale: 'auto',
  sendWhileBusy: 'queued',
  processDisplay: 'fold',
  goalMode: false,
}

function renderGeneral(patch: Partial<Prefs> = {}): string {
  return render(
    createElement(GeneralPage, {
      hidden: false,
      prefs: { ...偏好, ...patch },
      profile: 'danger-full',
      settingsFile: '/tmp/daluo/settings.json',
      onSeg: () => undefined,
      onFontStep: () => undefined,
      onCopyFile: () => undefined,
    }),
  )
}

function renderModels(groups: ModelGroup[], current: string | null = 'deepseek-v4-flash'): string {
  return render(
    createElement(ModelsPage, {
      hidden: false,
      groups,
      current,
      defaultModel: 'deepseek-v4-pro',
      onSwitch: () => undefined,
      onRefresh: () => undefined,
      onSaveDefault: () => undefined,
    }),
  )
}

function renderProvider(catalog: ProviderCatalog | null, groups: ModelGroup[] = fakeModelGroups(), loadError: string | null = null): string {
  return render(
    createElement(ProviderPage, {
      hidden: false,
      catalog,
      groups,
      loadError,
      testText: null,
      testOk: false,
      testing: false,
      onRefresh: () => undefined,
      onSave: () => undefined,
      onTest: () => undefined,
      onActivate: () => undefined,
      onRemove: () => undefined,
    }),
  )
}

function renderPlugins(rows: PluginUiRow[], savingId: string | null = null, error: string | null = null, loading = false): string {
  return render(
    createElement(PluginsPage, {
      hidden: false,
      rows,
      loading,
      error,
      savingId,
      onReload: () => undefined,
      onSet: () => undefined,
    }),
  )
}

describe('通用设置页：骨架 id + 分段控件 aria-pressed 跟随偏好', () => {
  it('六个旧 id 都在；主题/缩放/发送/过程/目标按当下偏好高亮', () => {
    const html = renderGeneral()
    for (const id of ['setpage-general', 'set-theme', 'set-scale', 'set-busy', 'set-process', 'set-goal', 'set-profile', 'set-file']) {
      expect(html).toContain(`id="${id}"`)
    }
    expect(html).toMatch(/id="set-theme"[^>]*>.*?data-v="light" aria-pressed="true"/)
    expect(html).toMatch(/id="set-scale"[^>]*>.*?data-v="auto" aria-pressed="true"/)
    expect(html).toMatch(/data-v="queued" aria-pressed="true"/)
    expect(html).toMatch(/data-v="expand" aria-pressed="false"/)
    expect(html).toMatch(/data-v="on" aria-pressed="false"/)
    expect(html).toContain('id="font-val">14<')
  })

  it('偏好变了：暗色 / 1.5 倍 / 插话 / 全摊开 / 目标开', () => {
    const html = renderGeneral({ theme: 'dark', scale: 1.5, sendWhileBusy: 'steering', processDisplay: 'expand', goalMode: true })
    expect(html).toMatch(/data-v="dark" aria-pressed="true"/)
    expect(html).toMatch(/data-v="1.5" aria-pressed="true"/)
    expect(html).toMatch(/data-v="steering" aria-pressed="true"/)
    expect(html).toMatch(/data-v="expand" aria-pressed="true"/)
    expect(html).toMatch(/data-v="on" aria-pressed="true"/)
  })

  it('字号到边界时对应步进钮禁用；权限档用用户词（不露 danger-full）；配置路径原样', () => {
    expect(renderGeneral({ fontSize: 12 })).toMatch(/id="font-dec"[^>]*disabled/)
    expect(renderGeneral({ fontSize: 18 })).toMatch(/id="font-inc"[^>]*disabled/)
    expect(renderGeneral()).not.toMatch(/id="font-dec"[^>]*disabled/)
    expect(renderGeneral()).toContain('id="set-profile">完全权限<')
    expect(renderGeneral()).toContain('/tmp/daluo/settings.json')
  })
})

describe('模型页：分组目录 + 当前/默认 + 失败如实显示', () => {
  it('分组名 / baseUrl / 模型 / 当前标记 / 失败原因都在；当前那条的切换钮禁用', () => {
    const html = renderModels(fakeModelGroups())
    expect(html).toContain('本地网关')
    expect(html).toContain('http://127.0.0.1:18999/v1')
    expect(html).toContain('deepseek-v4-flash')
    expect(html).toContain('deepseek-v4-pro')
    expect(html).toContain('本会话当前')
    expect(html).toContain('目录取不到：连不上：ECONNREFUSED')
    expect(html).toContain('id="set-model-current"')
    expect(html).toContain('id="set-model-default"')
    expect(html).toContain('当前默认 deepseek-v4-pro')
    // 当前行那枚「切到它」禁用，另一行可点
    expect([...html.matchAll(/disabled=""/g)]).toHaveLength(1)
  })

  it('目录取不到（没有任何分组）：如实说，不画空表', () => {
    const html = renderModels([], null)
    expect(html).toContain('id="set-model-catalog-failure"')
    expect(html).toContain('取不到模型目录')
    expect(html).toContain('本会话当前')
  })
})

describe('提供方页：目录现状 / 凭证 / 保存测试动作 / 空态', () => {
  it('列表、凭证「有/没有」、当前进程在用、目录分组与失败原因', () => {
    const html = renderProvider(fakeCatalog())
    expect(html).toContain('本地网关')
    expect(html).toContain('备用')
    expect(html).toContain('有凭证')
    expect(html).toContain('没凭证')
    expect(html).toContain('id="pv-running">http://127.0.0.1:18999/v1 · deepseek-v4-flash<')
    expect(html).toContain('id="pv-note"')
    expect(html).toContain('目录现状（按提供方分组）')
    expect(html).toContain('目录取不到：备用：连不上：ECONNREFUSED')
    expect(html).toContain('id="pv-save"')
    expect(html).toContain('id="pv-test"')
    expect(html).toContain('id="pv-activate"')
    expect(html).toContain('id="pv-remove"')
  })

  it('选中当前那条时详情卡：密钥只显示尾四位、留空不改动；模型列表与窗口徽章', () => {
    const html = renderProvider(fakeCatalog())
    expect(html).toContain('placeholder="已配置（尾四位 ab12）——留空不改动"')
    expect(html).toContain('已配置（尾四位 ab12）——留空就是不改动')
    expect(html).toContain('deepseek-v4-flash')
    expect(html).toContain('128K')
    expect(html).toContain('已关闭')
    expect(html).toContain('OpenAI 兼容（chat/completions）')
  })

  it('读不到目录：如实显示错误，不画表单', () => {
    const html = renderProvider(null, [], '读不到提供方配置：unauthorized')
    expect(html).toContain('读不到提供方配置：unauthorized')
    expect(html).not.toContain('id="pv-save"')
  })

  it('没有提供方：列表空态 + 新增态草稿（未保存）', () => {
    const html = renderProvider({ ...fakeCatalog(), providers: [], activeProviderId: '' }, [])
    expect(html).toContain('还没有提供方——点右上「＋ 添加供应商」。')
    expect(html).toContain('未保存')
    expect(html).toContain('还没有模型。')
    expect(html).toContain('还没有提供方')
    expect(html).not.toContain('id="pv-remove"')
  })
})

describe('插件页：三种控件的值/禁用态 + 空态 + 失败提示', () => {
  it('toggle 开/关、select 选项、text 初始值、行 note 都来自服务端数据', () => {
    const html = renderPlugins(fakePluginRows())
    expect(html).toContain('拒绝 bash（插件提供）')
    expect(html).toMatch(/data-v="true" aria-pressed="true"[^>]*>开</)
    expect(html).toMatch(/data-v="false" aria-pressed="false"[^>]*>关</)
    expect(html).toContain('调试')
    expect(html).toContain('普通')
    expect(html).toMatch(/aria-label="备注"[^>]*value="现有备注"/)
    expect(html).toContain('这个开关连着决策点')
  })

  it('正在保存的那一行只禁用它自己的控件（别的行照常可点）', () => {
    const html = renderPlugins(fakePluginRows(), 'row-toggle')
    expect([...html.matchAll(/disabled=""/g)]).toHaveLength(2) // toggle 的两枚 seg
    expect(html).not.toMatch(/aria-label="备注"[^>]*disabled/)
  })

  it('空态：没有插件行时如实说（不是空白页）', () => {
    const html = renderPlugins([])
    expect(html).toContain('这个装配里没有插件贡献设置行。')
    expect(html).not.toMatch(/id="plugin-empty"[^>]*hidden/)
    expect(html).not.toMatch(/id="plugin-rows"[^>]*>.*setrow/)
  })

  it('加载中 / 读失败都如实显示（失败带服务端原话，不静默）', () => {
    expect(renderPlugins([], null, null, true)).toContain('读取中…')
    const html = renderPlugins([], null, '读不到插件设置行：注册表坏了')
    expect(html).toContain('id="plugin-error"')
    expect(html).toContain('读不到插件设置行：注册表坏了')
  })

  it('认不出的 kind 如实说，不猜', () => {
    const html = renderPlugins([{ id: 'x', label: '滑块', kind: 'slider' as PluginUiRow['kind'], value: 1 }])
    expect(html).toContain('这个控件本页不认：slider')
  })
})
