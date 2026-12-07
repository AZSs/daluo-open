import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import { 全局槽位注册表 } from '../pluginClient/registry.ts'

import { Icon } from '../icons.tsx'
import { 用外点与Esc关闭 } from '../useDismissPopover.ts'

import {
  fetchPlugins, fetchProviders, fetchSettings, providerOp, saveSettings, testProvider,
  type ProviderData, type ProvidersData, type SettingsData,
} from '../api.ts'
import { fetchPluginUi, type PluginUiRowData } from '../pluginUiApi.ts'
import { 插件设置分区s } from '../pluginSections.ts'
import { PluginSectionPage } from './PluginSectionPage.tsx'
import { 测试文案 } from '../providerTestText.ts'
import {
  加模型行, 删模型行, 合并拉取, 改名字, 改启用, 改窗口, 换行, 保存用模型清单, 模型行问题, 模型行们,
  生效输入类型, 切换输入类型, 输入类型来源, type 模型行,
} from '../providerModels.ts'
import type { ModelInputType } from '../api.ts'
import { PluginSettings } from './PluginSettings.tsx'

type Section = 'appearance' | 'providers' | 'plugins' | 'about'

interface SettingsPageProps {
  /** 返回会话（设置是整页视图，不是弹层）。 */
  readonly onClose: () => void
  readonly onTheme: (theme: 'light' | 'dark') => void
}

/** 设置（模块 7）：整页 + 左分节导航；**多套提供方**各自可配、可切、可测。 */
export function SettingsPage({ onClose, onTheme }: SettingsPageProps) {
  /**
   * 小节深链（2026-11-30）：`?view=settings&section=providers` / `&plugin=custom:<pluginId>/<id>`。
   * 为什么加：设置是整页、分节在客户端状态里，之前**没法直接打开某一节**（截图与"把这个设置页发我"都做不到）。
   * 非法值一律回落到外观（不猜、不报错）。
   */
  const 深链 = new URLSearchParams(location.search)
  const 深链分区 = 深链.get('section')
  const 深链插件 = 深链.get('plugin')
  const [section, setSection] = useState<Section>(
    深链分区 === 'providers' || 深链分区 === 'plugins' || 深链分区 === 'about' || 深链分区 === 'appearance'
      ? 深链分区
      : 'appearance',
  )
  /** 插件注册的设置分区（客户端插件经 `settings.section` 槽位提供自己的页面）。 */
  const 分区版本 = useSyncExternalStore(全局槽位注册表.subscribe, 全局槽位注册表.getVersion)
  const 插件分区s = useMemo(() => 全局槽位注册表.componentsOf('settings.section'), [分区版本])
  const [插件分区, set插件分区] = useState<string | null>(
    深链插件 !== null && 深链插件.startsWith('custom:') ? 深链插件 : null,
  )
  /**
   * 通用插件分区（2026-11-20 用户口径：**插件都要有自己的独立分区**，不只是 POPO/皮肤那种自定义页）：
   * 数据来自既有 `GET /plugin-ui`（设置行，id 前缀 = 插件 id）+ `GET /plugins`（插件展示名）；
   * 已有自定义分区页（`settings.section` 带 `forPlugin`）的插件不再生成通用分区（同一插件只一页）。
   */
  const [设置行s, set设置行s] = useState<readonly PluginUiRowData[]>([])
  const [插件标题表, set插件标题表] = useState<ReadonlyMap<string, string>>(new Map())
  const 刷新设置行 = async (): Promise<void> => {
    try {
      const [行数据, 插件清单] = await Promise.all([fetchPluginUi(), fetchPlugins()])
      set设置行s(行数据.rows)
      const 表 = new Map<string, string>()
      for (const card of [...(插件清单.builtin ?? []), ...(插件清单.user ?? [])]) 表.set(card.id, card.title)
      set插件标题表(表)
    } catch {
      // 设置行读不到不该挡住设置页其它分区：分区退化为「暂无」，不弹错（插件页里有原话）
    }
  }
  useEffect(() => {
    void 刷新设置行()
  }, [])
  const 已认领 = useMemo(
    () => new Set(插件分区s.map((entry) => entry.forPlugin).filter((id): id is string => typeof id === 'string' && id !== '')),
    [插件分区s],
  )
  const 通用分区s = useMemo(
    () => 插件设置分区s(设置行s, 插件标题表, 已认领),
    [设置行s, 插件标题表, 已认领],
  )
  const [settings, setSettings] = useState<SettingsData | null>(null)
  const [providers, setProviders] = useState<ProvidersData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const 刷新 = async (): Promise<void> => {
    try {
      const [nextSettings, nextProviders] = await Promise.all([fetchSettings(), fetchProviders()])
      setSettings(nextSettings)
      setProviders(nextProviders)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  useEffect(() => {
    void 刷新()
    // 只在首次进入时拉一次；后面的刷新由各操作显式触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const 保存设置 = async (patch: Parameters<typeof saveSettings>[0]): Promise<void> => {
    try {
      setSettings(await saveSettings(patch))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <div className="settings" data-dsh-surface="settings">
      <div className="set-nav">
        <button className="back" onClick={onClose} title="返回会话">
          <span aria-hidden="true">←</span> 返回
        </button>
        <div className="gtitle">设置</div>
        {([
          ['palette', '外观', 'appearance'],
          ['cards', '模型与提供方', 'providers'],
          ['puzzle', '插件', 'plugins'],
          ['info', '关于', 'about'],
        ] as const).map(([icon, label, key]) => (
          <button key={key} className={插件分区 === null && section === key ? 'on' : ''} onClick={() => { set插件分区(null); setSection(key) }}>
            <Icon name={icon} />{label}
          </button>
        ))}
        {插件分区s.length === 0 ? null : (
          <>
            <div className="gtitle">插件设置</div>
            {插件分区s.map((entry) => {
              const key = `custom:${entry.pluginId}/${entry.id}`
              return (
                <button key={key} className={插件分区 === key ? 'on' : ''} onClick={() => { set插件分区(key) }}>
                  <Icon name="puzzle" />{entry.title ?? entry.id}
                </button>
              )
            })}
            {通用分区s.map((分区) => (
              <button key={`generic:${分区.id}`} className={插件分区 === `generic:${分区.id}` ? 'on' : ''} onClick={() => { set插件分区(`generic:${分区.id}`) }}>
                <Icon name="puzzle" />{分区.title}
              </button>
            ))}
          </>
        )}
      </div>

      <div className="set-body">
        {error === null ? null : (
          <div className="err-bar"><span className="warn">⚠</span><span className="grow">{error}</span><button className="btn" onClick={() => { void 刷新() }}>重试</button></div>
        )}
        {notice === null ? null : (
          <div className="save-bar"><span>✓</span><span className="grow">{notice}</span><button className="btn" onClick={() => { setNotice(null) }}>知道了</button></div>
        )}

        {插件分区 !== null ? (
          (() => {
            if (插件分区.startsWith('generic:')) {
              const id = 插件分区.slice('generic:'.length)
              const 分区 = 通用分区s.find((item) => item.id === id)
              if (分区 === undefined) return null
              return <PluginSectionPage title={分区.title} rows={分区.rows} onChanged={刷新设置行} />
            }
            const entry = 插件分区s.find((item) => `custom:${item.pluginId}/${item.id}` === 插件分区)
            if (entry === undefined) return null
            const Component = entry.Component as ComponentType
            return <Component />
          })()
        ) : section === 'appearance' ? (
          <外观节 p={{ settings, 保存设置, onTheme }} />
        ) : section === 'providers' ? (
          <提供方节 p={{ providers, 刷新, setError, setNotice }} />
        ) : section === 'plugins' ? (
          <PluginSettings />
        ) : (
          <关于节 p={{ settings, providers }} />
        )}
      </div>
    </div>
  )
}

/* ── 外观 ─────────────────────────────────────────────────── */

function 外观节({ p }: {
  readonly p: {
    readonly settings: SettingsData | null
    readonly 保存设置: (patch: Parameters<typeof saveSettings>[0]) => Promise<void>
    readonly onTheme: (theme: 'light' | 'dark') => void
  }
}) {
  const { settings, 保存设置, onTheme } = p
  const theme = settings?.values.theme ?? 'light'
  return (
    <>
      <div className="set-title"><h2>外观</h2><span className="muted">只影响这台机器上的这个浏览器 · 立即生效，不需要保存</span></div>
      <div className="set-sec">
        <h3>显示</h3>
        <div className="set-row">
          <div className="k">
            <b>主题</b>
            <span>深色 / 浅色都会写进设置文件（`/settings`），换浏览器也一致</span>
          </div>
          <div className="seg">
            {theme === 'system' ? <span className="pill">当前：跟随系统（选一个就固定下来）</span> : null}
            {(['light', 'dark'] as const).map((value) => (
              <button key={value} className={theme === value ? 'on' : ''} onClick={() => {
                onTheme(value)
                void 保存设置({ theme: value })
              }}>{value === 'light' ? '浅色' : '深色'}</button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <div className="k">
            <b>字号</b>
            <span>消息与工具卡的基础字号（会随主题一起写盘）</span>
          </div>
          <div className="seg">
            {([13, 14, 16] as const).map((value) => (
              <button key={value} className={(settings?.values.fontSize ?? 14) === value ? 'on' : ''} onClick={() => { void 保存设置({ fontSize: value }) }}>
                {value === 13 ? '紧凑' : value === 14 ? '标准' : '宽松'}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

/* ── 提供方与模型 ─────────────────────────────────────────── */

interface 提供方节Props {
  readonly providers: ProvidersData | null
  readonly 刷新: () => Promise<void>
  readonly setError: (value: string | null) => void
  readonly setNotice: (value: string | null) => void
}

interface 表单 {
  readonly id?: string
  readonly name: string
  readonly baseUrl: string
  readonly apiKey: string
  readonly clearApiKey: boolean
  readonly contextWindowTokens: string
  /**
   * 模型目录的行（决策 92）。**编辑卡里就是它的真相**：保存时整表发给服务端（整表替换），
   * 所以行里必须带着面板不编辑的字段（`vision` 旧位 / `charsPerToken`），否则一存就丢。
   */
  readonly models: readonly 模型行[]
}

const 空表单: 表单 = { name: '', baseUrl: '', apiKey: '', clearApiKey: false, contextWindowTokens: '', models: [] }

function 提供方节({ p }: { readonly p: 提供方节Props }) {
  const { providers, 刷新, setError, setNotice } = p
  const [form, setForm] = useState<表单>(空表单)
  const [busy, setBusy] = useState(false)
  const [测试结果, set测试结果] = useState<Record<string, string>>({})
  /** 「⋯」菜单：哪一家的开着（同一时刻只有一家，够用）。 */
  const [更多菜单, set更多菜单] = useState<string | null>(null)
  const 菜单容器 = useRef<Record<string, HTMLSpanElement | null>>({})
  /**
   * hook 要的是**引用稳定**的 `RefObject`（`useEffect` 依赖数组里有它）：不能直接传
   * `{ get current() {...} }` 这种每次渲染新建的对象，否则 effect 每帧重挂。
   * 所以包一层稳定 ref，在 getter 里按当前开着的 id 取。
   */
  const 当前菜单容器 = useRef<HTMLSpanElement | null>(null)
  当前菜单容器.current = 更多菜单 === null ? null : 菜单容器.current[更多菜单] ?? null
  const 关更多菜单 = useCallback(() => { set更多菜单(null) }, [])
  用外点与Esc关闭({ 打开: 更多菜单 !== null, 关闭: 关更多菜单, 容器: 当前菜单容器 })
  // 「获取模型」：从提供方接口拉清单，用户勾选要添加的（用户要求：不铺全量目录，让客户自己挑）
  const [选择器, set选择器] = useState<{ providerId: string; name: string; 全部: readonly string[]; 选中: readonly string[]; 过滤: string } | null>(null)
  const 筛选框 = useRef<HTMLInputElement | null>(null)
  const 选择器开着 = 选择器 !== null
  useEffect(() => {
    if (!选择器开着) return
    筛选框.current?.focus()
    const 按外面 = (event: MouseEvent): void => {
      const 目标 = event.target
      if (!(目标 instanceof Element)) return
      if (目标.closest('.picker') !== null) return
      if (目标.closest('[data-picker-trigger]') !== null) return
      set选择器(null)
    }
    const 按Esc = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') set选择器(null)
    }
    document.addEventListener('mousedown', 按外面)
    document.addEventListener('keydown', 按Esc)
    return () => {
      document.removeEventListener('mousedown', 按外面)
      document.removeEventListener('keydown', 按Esc)
    }
  }, [选择器开着])

  const 操作 = async (run: () => Promise<unknown>, after?: string): Promise<void> => {
    setBusy(true)
    try {
      await run()
      await 刷新()
      setError(null)
      if (after !== undefined) setNotice(after)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const 提交表单 = async (): Promise<void> => {
    await 操作(() => providerOp({
      op: form.id === undefined ? 'add' : 'update',
      ...(form.id === undefined ? {} : { id: form.id }),
      name: form.name,
      baseUrl: form.baseUrl,
      ...(form.apiKey === '' ? {} : { apiKey: form.apiKey }),
      ...(form.clearApiKey ? { clearApiKey: true } : {}),
      ...(form.contextWindowTokens === '' ? {} : { contextWindowTokens: form.contextWindowTokens }),
      // 模型目录整表回传（决策 92）：`models` 键在 = 替换清单，所以行里未编辑的字段必须一起带上
      models: 保存用模型清单(form.models),
    }), form.id === undefined ? '已新增提供方' : '已保存提供方')
    setForm(空表单)
  }

  const 编辑 = (provider: ProviderData): void => {
    setForm({
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: '',
      clearApiKey: false,
      contextWindowTokens: provider.contextWindowTokens === undefined ? '' : String(provider.contextWindowTokens),
      models: 模型行们(provider.models),
    })
  }

  const 获取模型 = async (provider: ProviderData): Promise<void> => {
    set测试结果((current) => ({ ...current, [provider.id]: '拉取模型清单…' }))
    try {
      const result = await testProvider({ id: provider.id })
      if (result.modelsOk !== true) {
        set测试结果((current) => ({ ...current, [provider.id]: `拉取失败：${(result.errors ?? []).join('；') || '取不到清单'}` }))
        return
      }
      const 全部 = result.models ?? []
      set测试结果((current) => ({ ...current, [provider.id]: `接口返回 ${String(全部.length)} 个模型 · 补全${result.completionOk === true ? ' ✓' : '未测通'}` }))
      set选择器({ providerId: provider.id, name: provider.name, 全部, 选中: provider.models.map((m) => m.name), 过滤: '' })
    } catch (cause) {
      set测试结果((current) => ({ ...current, [provider.id]: `拉取失败：${cause instanceof Error ? cause.message : String(cause)}` }))
    }
  }

  /**
   * 「获取模型」勾选结果落哪：**正在编辑这家 ⇒ 并进草稿**（点「保存」才生效），否则立即存。
   *
   * 为什么不是一律立即存（改前的做法）：编辑卡里的模型行是**草稿**，若拉取一跳过草稿直接写盘，
   * 用户刚调好的窗口/输入类型还没保存就被覆盖回来了。两边都走 `合并拉取`——已有的行整行保留，
   * 只按勾选增删；存盘时用 `保存用模型清单` 把未编辑字段一起回传（整表替换，少回就丢）。
   */
  const 保存选中模型 = async (): Promise<void> => {
    if (选择器 === null) return
    const provider = providers?.providers.find((p) => p.id === 选择器.providerId)
    const 合并后 = 合并拉取(模型行们(provider?.models ?? []), 选择器.全部, 选择器.选中)
    set选择器(null)
    if (provider !== undefined && form.id === provider.id) {
      setForm({ ...form, models: 合并后 })
      setNotice(`已并入编辑草稿（${String(合并后.length)} 个模型）：点「保存」生效`)
      return
    }
    await 操作(() => providerOp({ op: 'update', id: 选择器.providerId, models: 保存用模型清单(合并后) }), `已保存 ${String(合并后.length)} 个模型`)
  }

  const 测试 = async (provider: ProviderData): Promise<void> => {
    set测试结果((current) => ({ ...current, [provider.id]: '测试中…' }))
    try {
      // 只测连通（最小补全真出话）+ 清单状态附注；**不展示模型清单**（用户 2026-11-04 定稿：
      // 「我点的是测试，那就应该是测试是否联通，而不是获取模型」——清单归下面那颗「获取模型」）。
      const result = await testProvider({ id: provider.id })
      set测试结果((current) => ({ ...current, [provider.id]: 测试文案(result) }))
    } catch (cause) {
      set测试结果((current) => ({ ...current, [provider.id]: `不通 · ${cause instanceof Error ? cause.message : String(cause)}` }))
    }
  }

  if (providers === null) return <div className="muted">载入提供方配置…</div>
  // 「图片」那一档的口径是「本行声明 > 提供方兜底」——所以编辑卡要能问到这条提供方的兜底值
  const 编辑中的提供方 = providers.providers.find((p) => p.id === form.id)

  return (
    <>
      <div className="set-title"><h2>模型与提供方</h2><span className="muted">可配多套，随时切换 · 密钥只显示末四位</span></div>

      <div className="card">
        <h3>提供方（{providers.providers.length} 套）</h3>
        <div className="sub">
          当前：{providers.providers.find((p) => p.id === providers.activeProviderId)?.name ?? '未配置'} ·
          进程实际连接：{providers.runningBaseUrl} / {providers.runningModel}
          {providers.envOverride.length === 0 ? '' : ` · 环境变量覆盖：${providers.envOverride.join(', ')}`}
        </div>
        {providers.providers.length === 0 ? (
          <div className="hint">还没有配置提供方。下面填一套（baseURL + 密钥 + 模型清单）就能用。</div>
        ) : (
          <div className="models">
            {providers.providers.map((provider) => (
              <div key={provider.id} style={{ position: 'relative' }} className={provider.id === providers.activeProviderId ? 'model on' : 'model'}>
                <div style={{ minWidth: 0 }}>
                  <div><span className="nm">{provider.name}</span>
                    {provider.id === providers.activeProviderId ? <span className="pill" style={{ marginLeft: 8 }}>当前</span> : null}
                    {provider.enabled ? null : <span className="pill" style={{ marginLeft: 8 }}>已关闭</span>}
                  </div>
                  <div className="tagm" style={{ marginLeft: 0 }}>{provider.baseUrl} · {provider.models.length} 个模型 · 密钥{provider.apiKeySet ? ` 已配置 · …${provider.apiKeyHint}` : ' 未配置'}</div>
                  {测试结果[provider.id] === undefined ? null : <div className="hint">{测试结果[provider.id]}</div>}
                </div>
                {/*
                  **只留两枚常驻按钮，其余进「⋯」**（2026-12-07 设置页重做）。
                  原来一行六枚「测试连通 / 获取模型 / 启用 / 编辑 / 停用 / 删除」同权重排开，
                  红色「删除」和「测试连通」看起来一样重要，而且当前提供方那行「启用」是禁用态
                  —— 六个按钮里三个在多数时候不能点。留下最高频的两枚（测试连通、编辑），
                  低频与危险操作（获取模型 / 停用 / 删除）收进菜单。
                */}
                <span className="tagm prov-acts">
                  <button className="btn" disabled={busy} onClick={() => { void 测试(provider) }} title="真打一次提供方：列清单 + 一次最小补全，只报连通/补全状态">测试连通</button>
                  <button className="btn" disabled={busy} onClick={() => { 编辑(provider) }}>编辑</button>
                  <span style={{ position: 'relative' }} ref={(node) => { 菜单容器.current[provider.id] = node }}>
                    <button
                      className="btn icon-only"
                      aria-label="更多操作"
                      title="更多操作"
                      disabled={busy}
                      onClick={() => { set更多菜单((open) => (open === provider.id ? null : provider.id)) }}
                    >
                      <Icon name="more" className="sm" />
                    </button>
                    {更多菜单 === provider.id ? (
                      <div className="menu prov-menu">
                        <button className="menu-item" data-picker-trigger="1" onClick={() => { set更多菜单(null); void 获取模型(provider) }}>
                          获取模型<span className="key">从接口拉清单</span>
                        </button>
                        <button
                          className="menu-item"
                          disabled={provider.id === providers.activeProviderId || !provider.enabled}
                          onClick={() => {
                            set更多菜单(null)
                            void 操作(() => providerOp({ op: 'activate', id: provider.id }), `已切到 ${provider.name}`)
                          }}
                        >
                          设为当前<span className="key">{provider.id === providers.activeProviderId ? '已是当前' : '切换'}</span>
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            set更多菜单(null)
                            void 操作(() => providerOp({ op: 'update', id: provider.id, enabled: provider.enabled ? false : true }), provider.enabled ? '已关闭' : '已开启')
                          }}
                        >
                          {provider.enabled ? '停用' : '开启'}<span className="key">保留配置</span>
                        </button>
                        <button
                          className="menu-item danger"
                          disabled={provider.id === providers.activeProviderId}
                          onClick={() => {
                            set更多菜单(null)
                            if (!window.confirm(`删除提供方「${provider.name}」？`)) return
                            void 操作(() => providerOp({ op: 'remove', id: provider.id }), '已删除')
                          }}
                        >
                          删除<span className="key">{provider.id === providers.activeProviderId ? '当前不可删' : '不可撤销'}</span>
                        </button>
                      </div>
                    ) : null}
                  </span>
                </span>
      {选择器 === null || 选择器.providerId !== provider.id ? null : (
        <div className="picker" data-picker="1">
          <div className="picker-head">
            <b>{选择器.name}</b>
            <span>· 接口返回 {选择器.全部.length} 个模型 · 已选 {选择器.选中.length}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button className="btn" onClick={() => { set选择器({ ...选择器, 选中: 选择器.全部 }) }}>全选</button>
              <button className="btn" onClick={() => { set选择器({ ...选择器, 选中: [] }) }}>清空</button>
            </span>
          </div>
          <input
            ref={筛选框}
            className="picker-search"
            value={选择器.过滤}
            placeholder="筛选模型名…（Esc 关闭）"
            onChange={(event) => { set选择器({ ...选择器, 过滤: event.target.value }) }}
          />
          <div className="picker-list">
            {选择器.全部
              .filter((name) => 选择器.过滤.trim() === '' || name.toLowerCase().includes(选择器.过滤.trim().toLowerCase()))
              .map((name) => {
                const checked = 选择器.选中.includes(name)
                const 已添加 = providers.providers.find((p) => p.id === 选择器.providerId)?.models.some((m) => m.name === name) === true
                return (
                  <label key={name} className={checked ? 'pick on' : 'pick'}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        set选择器({
                          ...选择器,
                          选中: checked ? 选择器.选中.filter((item) => item !== name) : [...选择器.选中, name],
                        })
                      }}
                    />
                    <span className="nm">{name}</span>
                    {已添加 ? null : <span className="pill">未添加</span>}
                  </label>
                )
              })}
            {选择器.全部.filter((name) => 选择器.过滤.trim() === '' || name.toLowerCase().includes(选择器.过滤.trim().toLowerCase())).length === 0 ? (
              <div className="picker-empty">没有匹配的模型</div>
            ) : null}
          </div>
          <div className="section-actions">
            <button className="btn" onClick={() => { set选择器(null) }}>取消</button>
            <button className="btn primary" disabled={busy} onClick={() => { void 保存选中模型() }}>保存勾选的 {选择器.选中.length} 个</button>
          </div>
        </div>
      )}
              </div>
            ))}
          </div>
        )}
        <div className="hint">模型清单从提供方接口拉取（`/provider/test` 的 `models`），勾选后才写进配置——列表只显示已添加的；窗口与「输入类型」在下面编辑卡里逐行改。</div>
        <div className="hint">配置文件：{providers.configFile}</div>
      </div>

      <div className="card">
        <h3>{form.id === undefined ? '新增提供方' : `编辑：${form.name}`}</h3>
        <div className="sub">
          模型目录可以手填，也可以点上面那行的「获取模型」从提供方接口拉清单再勾选——
          {form.id === undefined ? '这里的改动随「新增」一起落盘。' : '这里的改动随「保存」一起落盘。'}
        </div>
        <div className="form-grid">
          <label>名称<input value={form.name} placeholder="DeepSeek / 公司网关" onChange={(e) => { setForm({ ...form, name: e.target.value }) }} /></label>
          <label>baseURL<input value={form.baseUrl} placeholder="https://api.deepseek.com/v1" onChange={(e) => { setForm({ ...form, baseUrl: e.target.value }) }} /></label>
          <label>密钥<input type="password" value={form.apiKey} placeholder={form.id === undefined ? 'sk-…（可留空，用环境变量）' : '留空 = 不改'} onChange={(e) => { setForm({ ...form, apiKey: e.target.value }) }} /></label>
          <label>上下文窗口<input value={form.contextWindowTokens} placeholder="1000000（可留空）" onChange={(e) => { setForm({ ...form, contextWindowTokens: e.target.value }) }} /></label>
        </div>
        {form.id === undefined ? null : (
          <label className="check"><input type="checkbox" checked={form.clearApiKey} onChange={(e) => { setForm({ ...form, clearApiKey: e.target.checked }) }} />清除已存的密钥</label>
        )}
        <模型目录
          行s={form.models}
          提供方能看={编辑中的提供方?.vision}
          改={(下一批) => { setForm({ ...form, models: 下一批 }) }}
        />
        {模型行问题(form.models) === null ? null : <div className="mdir-error">⚠ {模型行问题(form.models)}</div>}
        <div className="section-actions">
          {form.id === undefined ? null : <button className="btn" onClick={() => { setForm(空表单) }}>取消编辑</button>}
          <button className="btn primary" disabled={busy || form.baseUrl.trim() === '' || 模型行问题(form.models) !== null} onClick={() => { void 提交表单() }}>
            {form.id === undefined ? '新增' : '保存'}
          </button>
        </div>
      </div>

    </>
  )
}

/* ── 模型目录（编辑卡里的行） ─────────────────────────────── */

/**
 * 模型目录的行内编辑（`spec/web-ui.md` 决策 92）：模型 ID / 上下文窗口 / 输入类型 / 启用 / 删除。
 *
 * **为什么要有这一块**：改前模型清单只能在「获取模型」弹窗里勾名字——而「这个模型能不能看图」是
 * 模型属性（`models[].vision`），没有任何地方能声明它，于是 Web 的发图闸（`/models` 的 `currentVision`）
 * 只能靠手改 `config.json` 才为 true。参照 dsh 的模型行补上（用户 2026-12-06 指定参考图）。
 *
 * 输入类型两格的口径与 dsh 同款：**成对勾选、至少留一种**（最后一个勾不可取消）；
 * 「图片」是**真开关**（勾了才把图随请求发出去），「文本」大罗每轮都发、取消它只表达上游能力。
 */
function 模型目录({ 行s, 提供方能看, 改 }: {
  readonly 行s: readonly 模型行[]
  readonly 提供方能看: boolean | undefined
  readonly 改: (下一批: readonly 模型行[]) => void
}) {
  return (
    <div className="mdir">
      <div className="mdir-head">
        <b>模型目录</b>
        <span className="muted">
          {行s.length === 0
            ? '还没有模型：手填一行，或用上面那行的「获取模型」从接口拉'
            : `${String(行s.length)} 个模型 · 顺序即选择器顺序`}
        </span>
      </div>
      {行s.map((row, at) => {
        const 生效 = 生效输入类型(row, 提供方能看)
        const 来源 = 输入类型来源(row, 提供方能看)
        return (
          <div className="mrow" key={at}>
            <input
              value={row.name}
              placeholder="模型 ID（如 deepseek-chat）"
              aria-label={`模型 ID ${String(at + 1)}`}
              onChange={(event) => { 改(换行(行s, at, 改名字(row, event.target.value))) }}
            />
            <input
              value={row.contextWindowTokens ?? ''}
              placeholder="上下文窗口（可留空）"
              inputMode="numeric"
              aria-label={`上下文窗口 ${String(at + 1)}`}
              onChange={(event) => { 改(换行(行s, at, 改窗口(row, event.target.value))) }}
            />
            <span className="mchecks" role="group" aria-label={`输入类型 ${String(at + 1)}`}>
              {(['text', 'image'] as const).map((类型: ModelInputType) => {
                const 勾上 = 生效.includes(类型)
                return (
                  <label
                    key={类型}
                    className="mcheck"
                    title={类型 === 'image'
                      ? `图片：勾了才把图片随请求发出去（${来源 === '声明' ? '本行声明' : 来源 === '提供方' ? '随提供方兜底' : '没声明 = 不发图'}）`
                      : '文本：大罗每轮请求都会带文本'}
                  >
                    <input
                      type="checkbox"
                      checked={勾上}
                      disabled={勾上 && 生效.length === 1}
                      onChange={(event) => { 改(换行(行s, at, 切换输入类型(row, 类型, event.target.checked, 提供方能看))) }}
                    />
                    {类型 === 'text' ? '文本' : '图片'}
                  </label>
                )
              })}
            </span>
            <label className="mcheck" title="停用 = 配置留着，不进模型选择器">
              <input
                type="checkbox"
                checked={row.enabled !== false}
                onChange={(event) => { 改(换行(行s, at, 改启用(row, event.target.checked))) }}
              />启用
            </label>
            <button className="btn danger" title="删除这一行" onClick={() => { 改(删模型行(行s, at)) }}>删除</button>
          </div>
        )
      })}
      <div>
        <button className="btn" onClick={() => { 改(加模型行(行s)) }}>＋ 添加模型</button>
      </div>
    </div>
  )
}

/* ── 关于 ─────────────────────────────────────────────────── */
function 关于节({ p }: { readonly p: { readonly settings: SettingsData | null; readonly providers: ProvidersData | null } }) {
  const { settings, providers } = p
  return (
    <>
      <div className="set-title"><h2>关于</h2><span className="muted">大罗 · v0.1</span></div>
      <div className="card">
        <h3>本机服务</h3>
        <div className="field"><span className="k">地址</span><span className="v">{location.origin}</span></div>
        <div className="field"><span className="k">模式</span><span className="v">本机 loopback · 免 token</span></div>
        <div className="field"><span className="k">设置文件</span><span className="v">{settings?.file ?? '—'}</span></div>
        <div className="field"><span className="k">提供方配置</span><span className="v">{providers?.configFile ?? '—'}</span></div>
      </div>
      <div className="card">
        <h3>运行中连接</h3>
        <div className="field"><span className="k">baseURL</span><span className="v">{providers?.runningBaseUrl ?? '—'}</span></div>
        <div className="field"><span className="k">模型</span><span className="v">{providers?.runningModel ?? '—'}</span></div>
        <div className="field"><span className="k">环境变量覆盖</span><span className="v">{providers === null || providers.envOverride.length === 0 ? '无' : providers.envOverride.join(', ')}</span></div>
      </div>
    </>
  )
}
