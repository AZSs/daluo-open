/**
 * 设置浮层（`spec/web-frontend.md` 第 6 步 + `spec/settings.md` 决策 5/64）：四页导航 + 面板骨架。
 *
 * 结构/class/id 沿用旧页面（`packages/server/src/ui/html.ts:162-255`）：
 * `.setoverlay/#settings-panel` → `.setmask/#settings-mask` → `.setpanel` → `.setnav`（`.navcell` 页签）
 * → `.setcontent`（`.setheader` + `.setnote` + `.setpages`）。**换了渲染层，不重画样式**。
 *
 * 数据纪律（全部「服务端为准、不做乐观更新」）：
 *   · 通用页：写 `POST /settings`（`store.setPref`，失败由 store 的提示条如实转出）；
 *   · 模型页：读 `GET /models` 的 groups（`store.models`），切换走 `store.switchModel`；
 *   · 提供方页：读 `GET /provider`，保存/测试/设为当前都重新拿服务端回执，失败不静默；
 *   · 插件页：读/写 `GET|POST /plugin-ui`，**写完无条件重拉**（`applyPluginValue`）。
 *
 * 打开时现问（旧 `openSettings` 的同一条纪律：插件/提供方配置可能刚被别处改过，缓存只会给出过时界面）。
 * Esc 与点遮罩都收起（旧 `page.js:4361-4370`），点面板内部不收起。
 */
import { useEffect, useState, type JSX } from 'react'

import type { PluginUiRow } from '../lib/types.ts'
import { store } from '../state/store.ts'
import { useStore } from '../state/useStore.ts'

import { errorMessage, settingsApi } from './api.ts'
import { GeneralPage } from './GeneralPage.tsx'
import { ModelsPage } from './ModelsPage.tsx'
import { PluginsPage } from './PluginsPage.tsx'
import { ProviderPage } from './ProviderPage.tsx'
import { saveDefaultModel, type ModelGroupView, type ModelRowView } from './model.ts'
import { segPatch, stepFontSize, type SegPrefKey } from './pref.ts'
import { applyPluginValue, loadPluginRowsFrom } from './plugin.ts'
import {
  activateProvider,
  loadProviderCatalog,
  removeProvider,
  saveProviderDraft,
  testProviderDraft,
  type ProviderCatalog,
  type ProviderDraft,
} from './provider.ts'

type SettingsTab = 'general' | 'models' | 'provider' | 'plugins'

/** 四页导航（旧页面三页 + 拆出来的「提供方」页；标签文字沿用旧页面）。 */
const TABS: readonly { id: SettingsTab; label: string }[] = [
  { id: 'general', label: '通用设置' },
  { id: 'models', label: '模型' },
  { id: 'provider', label: '提供方' },
  { id: 'plugins', label: '插件' },
]

export function SettingsPanel(input: { open: boolean; onClose: () => void }): JSX.Element | null {
  const state = useStore()
  const [tab, setTab] = useState<SettingsTab>('general')
  const [catalog, setCatalog] = useState<ProviderCatalog | null>(null)
  const [providerError, setProviderError] = useState<string | null>(null)
  const [testText, setTestText] = useState<string | null>(null)
  const [testOk, setTestOk] = useState(false)
  const [testing, setTesting] = useState(false)
  const [pluginRows, setPluginRows] = useState<PluginUiRow[]>([])
  const [pluginError, setPluginError] = useState<string | null>(null)
  const [pluginLoading, setPluginLoading] = useState(false)
  const [pluginSavingId, setPluginSavingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // 打开时现问插件行 + 提供方目录，并刷新一次模型目录（旧 openSettings 的三次取数）。
  useEffect(() => {
    if (!input.open) return
    let alive = true
    setPluginLoading(true)
    setTestText(null)
    // 上次那枚回执不带进这一次（旧 openSettings：它说的是上一次的操作）
    setNotice(null)
    void (async () => {
      const [plugins, provider] = await Promise.all([loadPluginRowsFrom(settingsApi), loadProviderCatalog(settingsApi)])
      if (!alive) return
      setPluginRows(plugins.rows)
      setPluginError(plugins.error)
      setPluginLoading(false)
      setCatalog(provider.catalog)
      setProviderError(provider.error)
    })()
    void store.loadModels(state.session?.name)
    return () => {
      alive = false
    }
  }, [input.open])

  // Esc 收起（与旧页面同键；点遮罩在 mask 的 onClick 上）。
  useEffect(() => {
    if (!input.open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') input.onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [input.open, input.onClose])

  // 面板内回执是一次操作的确认，不是正文：6s 后自己消失（旧 `setNoteTimer` 同款）。
  useEffect(() => {
    if (notice === null) return
    const timer = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  if (!input.open) return null

  // 面板内回执优先用本页操作的回执；否则把 store 的提示条也画进面板（旧 `note()` 的「谁在前台报给谁」）。
  const noticeText = notice ?? state.note?.text ?? null

  const handleSeg = (key: SegPrefKey, value: string): void => {
    void store.setPref(segPatch(key, value))
  }

  const handleFontStep = (delta: number): void => {
    void store.setPref({ fontSize: stepFontSize(state.prefs.fontSize, delta) })
  }

  const handleCopyFile = (): void => {
    const file = state.settingsFile
    if (file === null || file === '') {
      store.note('还不知道配置文件路径：GET /settings 没回 file', 'error')
      return
    }
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
    if (clipboard === undefined) {
      store.note(`复制不了（浏览器没给剪贴板 API）：${file}`, 'error')
      return
    }
    clipboard.writeText(file).then(
      () => store.note(`已复制配置路径：${file}`),
      (error: unknown) => store.note(`复制失败：${errorMessage(error)}`, 'error'),
    )
  }

  const handleRefreshProvider = (): void => {
    // 刷新 = 重读事实：上次的测试结论是对旧配置测的，不该留着（旧 pv-refresh 清 pvStatus 同理）。
    setTestText(null)
    setTestOk(false)
    void (async () => {
      const result = await loadProviderCatalog(settingsApi)
      setCatalog(result.catalog)
      setProviderError(result.error)
      // 提供方/当前那条可能变了 ⇒ 模型目录也跟着重读（旧 pv-refresh 里 loadModelPage 同理）。
      await store.loadModels(state.session?.name)
    })()
  }

  const handleSaveProvider = (draft: ProviderDraft): void => {
    // 配置变了 ⇒ 旧的测试结论不再代表现在这份配置。
    setTestText(null)
    setTestOk(false)
    void (async () => {
      const result = await saveProviderDraft(settingsApi, draft)
      if (result.catalog !== null) setCatalog(result.catalog)
      setProviderError(result.error)
      if (result.notice !== null) setNotice(result.notice)
      if (result.catalog !== null) await store.loadModels(state.session?.name)
    })()
  }

  const handleTestProvider = (draft: ProviderDraft): void => {
    void (async () => {
      setTesting(true)
      setTestText(null)
      const result = await testProviderDraft(settingsApi, draft)
      setTesting(false)
      setTestText(result.text)
      setTestOk(result.ok)
      if (result.notice !== null) setNotice(result.notice)
    })()
  }

  const handleActivateProvider = (id: string, name: string): void => {
    void (async () => {
      const result = await activateProvider(settingsApi, id, name)
      if (result.catalog !== null) setCatalog(result.catalog)
      setProviderError(result.error)
      if (result.notice !== null) setNotice(result.notice)
      if (result.catalog !== null) await store.loadModels(state.session?.name)
    })()
  }

  const handleRemoveProvider = (id: string, name: string): void => {
    void (async () => {
      const result = await removeProvider(settingsApi, id, name)
      if (result.catalog !== null) setCatalog(result.catalog)
      setProviderError(result.error)
      if (result.notice !== null) setNotice(result.notice)
      if (result.catalog !== null) await store.loadModels(state.session?.name)
    })()
  }

  const handleReloadPlugins = (): void => {
    setPluginLoading(true)
    void (async () => {
      const result = await loadPluginRowsFrom(settingsApi)
      setPluginRows(result.rows)
      setPluginError(result.error)
      setPluginLoading(false)
    })()
  }

  const handleSetPlugin = (row: PluginUiRow, value: unknown): void => {
    setPluginSavingId(row.id)
    void (async () => {
      const result = await applyPluginValue(settingsApi, row.id, value)
      setPluginRows(result.rows)
      setPluginError(result.error)
      setPluginSavingId(null)
      if (result.error !== null) setNotice(result.error)
    })()
  }

  const handleSwitchModel = (group: ModelGroupView, model: ModelRowView): void => {
    void store.switchModel(group.id, group.name, model.name)
  }

  const handleSaveDefaultModel = (model: string): void => {
    void (async () => {
      const result = await saveDefaultModel(settingsApi, model)
      setNotice(result.notice)
      if (result.ok) void store.loadModels(state.session?.name)
    })()
  }

  return (
    <div className="setoverlay" id="settings-panel" role="dialog" aria-modal="true" aria-label="设置">
      <div className="setmask" id="settings-mask" onClick={input.onClose} />
      <div className="setpanel">
        <div className="setnav">
          <div className="setnavtitle">设置</div>
          <div className="setnavlist" role="tablist" aria-label="设置分栏">
            {TABS.map((item) => (
              <button
                key={item.id}
                className="navcell"
                id={`setnav-${item.id}`}
                type="button"
                role="tab"
                data-page={item.id}
                aria-selected={tab === item.id}
                aria-controls={`setpage-${item.id}`}
                onClick={() => setTab(item.id)}
              >
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="setcontent">
          <div className="setheader">
            <button className="iconButton" id="settings-close" type="button" title="关闭" aria-label="关闭设置" onClick={input.onClose}>
              ×
            </button>
          </div>
          <div className="setnote" id="setnote" role="status" aria-live="polite" hidden={noticeText === null}>
            {noticeText ?? ''}
          </div>
          <div className="setpages">
            <GeneralPage
              hidden={tab !== 'general'}
              prefs={state.prefs}
              profile={state.profile}
              settingsFile={state.settingsFile}
              onSeg={handleSeg}
              onFontStep={handleFontStep}
              onCopyFile={handleCopyFile}
            />
            <ModelsPage
              hidden={tab !== 'models'}
              groups={state.models}
              current={state.currentModel}
              defaultModel={state.defaultModel}
              onSwitch={handleSwitchModel}
              onRefresh={() => void store.loadModels(state.session?.name)}
              onSaveDefault={handleSaveDefaultModel}
            />
            <ProviderPage
              hidden={tab !== 'provider'}
              catalog={catalog}
              groups={state.models}
              loadError={providerError}
              testText={testText}
              testOk={testOk}
              testing={testing}
              onRefresh={handleRefreshProvider}
              onSave={handleSaveProvider}
              onTest={handleTestProvider}
              onActivate={handleActivateProvider}
              onRemove={handleRemoveProvider}
            />
            <PluginsPage
              hidden={tab !== 'plugins'}
              rows={pluginRows}
              loading={pluginLoading}
              error={pluginError}
              savingId={pluginSavingId}
              onReload={handleReloadPlugins}
              onSet={handleSetPlugin}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
