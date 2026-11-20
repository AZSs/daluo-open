import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import { 全局槽位注册表 } from '../pluginClient/registry.ts'

import {
  fetchModels, fetchPlugins, fetchProviders, fetchSettings, providerOp, saveSettings, setModel, testProvider,
  type ModelsData, type ProviderData, type ProviderModelData, type ProvidersData, type SettingsData,
} from '../api.ts'
import { fetchPluginUi, type PluginUiRowData } from '../pluginUiApi.ts'
import { 插件设置分区s } from '../pluginSections.ts'
import { PluginSectionPage } from './PluginSectionPage.tsx'
import { 测试文案 } from '../providerTestText.ts'
import { PluginSettings } from './PluginSettings.tsx'

type Section = 'appearance' | 'providers' | 'plugins' | 'about'

interface SettingsPageProps {
  /** 返回会话（设置是整页视图，不是弹层）。 */
  readonly onClose: () => void
  /** 当前打开的会话（`/session-model` 用）；null = 还没选会话。 */
  readonly session: string | null
  readonly onTheme: (theme: 'light' | 'dark') => void
}

/** 设置（模块 7）：整页 + 左分节导航；**多套提供方**各自可配、可切、可测。 */
export function SettingsPage({ onClose, session, onTheme }: SettingsPageProps) {
  const [section, setSection] = useState<Section>('appearance')
  /** 插件注册的设置分区（客户端插件经 `settings.section` 槽位提供自己的页面）。 */
  const 分区版本 = useSyncExternalStore(全局槽位注册表.subscribe, 全局槽位注册表.getVersion)
  const 插件分区s = useMemo(() => 全局槽位注册表.componentsOf('settings.section'), [分区版本])
  const [插件分区, set插件分区] = useState<string | null>(null)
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
  const [models, setModels] = useState<ModelsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const 刷新 = async (): Promise<void> => {
    try {
      const [nextSettings, nextProviders, nextModels] = await Promise.all([
        fetchSettings(), fetchProviders(), fetchModels(session ?? undefined),
      ])
      setSettings(nextSettings)
      setProviders(nextProviders)
      setModels(nextModels)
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
          ['◐', '外观', 'appearance'],
          ['◇', '模型与提供方', 'providers'],
          ['✧', '插件', 'plugins'],
          ['ⓘ', '关于', 'about'],
        ] as const).map(([icon, label, key]) => (
          <button key={key} className={插件分区 === null && section === key ? 'on' : ''} onClick={() => { set插件分区(null); setSection(key) }}>
            <span className="g">{icon}</span>{label}
          </button>
        ))}
        {插件分区s.length === 0 ? null : (
          <>
            <div className="gtitle">插件设置</div>
            {插件分区s.map((entry) => {
              const key = `custom:${entry.pluginId}/${entry.id}`
              return (
                <button key={key} className={插件分区 === key ? 'on' : ''} onClick={() => { set插件分区(key) }}>
                  <span className="g">✧</span>{entry.title ?? entry.id}
                </button>
              )
            })}
            {通用分区s.map((分区) => (
              <button key={`generic:${分区.id}`} className={插件分区 === `generic:${分区.id}` ? 'on' : ''} onClick={() => { set插件分区(`generic:${分区.id}`) }}>
                <span className="g">✧</span>{分区.title}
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
          <提供方节 p={{ providers, models, session, 刷新, setError, setNotice }} />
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
      <div className="card">
        <h3>主题</h3>
        <div className="sub">深色/浅色都会写进设置文件（`/settings`），换浏览器也一致。</div>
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
      <div className="card">
        <h3>字号</h3>
        <div className="sub">消息与工具卡的基础字号（会随主题一起写盘）。</div>
        <div className="seg">
          {([13, 14, 16] as const).map((value) => (
            <button key={value} className={(settings?.values.fontSize ?? 14) === value ? 'on' : ''} onClick={() => { void 保存设置({ fontSize: value }) }}>
              {value === 13 ? '紧凑' : value === 14 ? '标准' : '宽松'}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

/* ── 提供方与模型 ─────────────────────────────────────────── */

interface 提供方节Props {
  readonly providers: ProvidersData | null
  readonly models: ModelsData | null
  readonly session: string | null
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
}

const 空表单: 表单 = { name: '', baseUrl: '', apiKey: '', clearApiKey: false, contextWindowTokens: '' }

function 提供方节({ p }: { readonly p: 提供方节Props }) {
  const { providers, models, session, 刷新, setError, setNotice } = p
  const [form, setForm] = useState<表单>(空表单)
  const [busy, setBusy] = useState(false)
  const [测试结果, set测试结果] = useState<Record<string, string>>({})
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

  const 保存选中模型 = async (): Promise<void> => {
    if (选择器 === null) return
    const provider = providers?.providers.find((p) => p.id === 选择器.providerId)
    const 已有窗口 = new Map((provider?.models ?? []).map((m) => [m.name, m.contextWindowTokens]))
    const selected = new Set(选择器.选中)
    const models: ProviderModelData[] = 选择器.全部.filter((name) => selected.has(name)).map((name) => {
      const win = 已有窗口.get(name)
      return win === undefined || win === '' ? { name } : { name, contextWindowTokens: win }
    })
    await 操作(() => providerOp({ op: 'update', id: 选择器.providerId, models }), `已保存 ${String(models.length)} 个模型`)
    set选择器(null)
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
                <span className="tagm" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button className="btn" disabled={busy} onClick={() => { void 测试(provider) }} title="真打一次提供方：列清单 + 一次最小补全，只报连通/补全状态">测试连通</button>
                  <button className="btn" data-picker-trigger="1" disabled={busy} onClick={() => { void 获取模型(provider) }}>获取模型</button>
                  <button className="btn" disabled={busy || provider.id === providers.activeProviderId || !provider.enabled} onClick={() => {
                    void 操作(() => providerOp({ op: 'activate', id: provider.id }), `已切到 ${provider.name}`)
                  }}>启用</button>
                  <button className="btn" disabled={busy} onClick={() => { 编辑(provider) }}>编辑</button>
                  <button className="btn" disabled={busy} onClick={() => {
                    void 操作(() => providerOp({ op: 'update', id: provider.id, enabled: provider.enabled ? false : true }), provider.enabled ? '已关闭' : '已开启')
                  }}>{provider.enabled ? '停用' : '开启'}</button>
                  <button className="btn danger" disabled={busy || provider.id === providers.activeProviderId} onClick={() => {
                    if (!window.confirm(`删除提供方「${provider.name}」？`)) return
                    void 操作(() => providerOp({ op: 'remove', id: provider.id }), '已删除')
                  }}>删除</button>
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
        <div className="hint">模型清单从提供方接口拉取（`/provider/test` 的 `models`），勾选后才写进配置——默认模型只显示已添加的。</div>
        <div className="hint">配置文件：{providers.configFile}</div>
      </div>

      <div className="card">
        <h3>{form.id === undefined ? '新增提供方' : `编辑：${form.name}`}</h3>
        <div className="sub">模型不在表单里手填：新增后在列表里点「获取模型」从提供方接口拉清单，勾选要用的那些。</div>
        <div className="form-grid">
          <label>名称<input value={form.name} placeholder="DeepSeek / 公司网关" onChange={(e) => { setForm({ ...form, name: e.target.value }) }} /></label>
          <label>baseURL<input value={form.baseUrl} placeholder="https://api.deepseek.com/v1" onChange={(e) => { setForm({ ...form, baseUrl: e.target.value }) }} /></label>
          <label>密钥<input type="password" value={form.apiKey} placeholder={form.id === undefined ? 'sk-…（可留空，用环境变量）' : '留空 = 不改'} onChange={(e) => { setForm({ ...form, apiKey: e.target.value }) }} /></label>
          <label>上下文窗口<input value={form.contextWindowTokens} placeholder="1000000（可留空）" onChange={(e) => { setForm({ ...form, contextWindowTokens: e.target.value }) }} /></label>
        </div>
        {form.id === undefined ? null : (
          <label className="check"><input type="checkbox" checked={form.clearApiKey} onChange={(e) => { setForm({ ...form, clearApiKey: e.target.checked }) }} />清除已存的密钥</label>
        )}
        <div className="section-actions">
          {form.id === undefined ? null : <button className="btn" onClick={() => { setForm(空表单) }}>取消编辑</button>}
          <button className="btn primary" disabled={busy || form.baseUrl.trim() === ''} onClick={() => { void 提交表单() }}>
            {form.id === undefined ? '新增' : '保存'}
          </button>
        </div>
      </div>

      <div className="card">
        <h3>默认模型</h3>
        <div className="sub">
          当前：{models?.current ?? '—'}（{models?.currentSource ?? '—'}）· 新会话默认：{models?.default ?? '—'}
          {session === null ? '' : ' · 改的是这个会话'}
        </div>
        <div className="pills">
          {(providers.providers.find((p) => p.id === providers.activeProviderId)?.models ?? [])
            .filter((model) => model.enabled !== false)
            .map((model) => (
              <button
                key={model.name}
                className={models?.current === model.name ? 'pill on' : 'pill'}
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void setModel(model.name, session ?? undefined)
                    .then(async () => { await 刷新(); setNotice(`已切到 ${model.name}`) })
                    .catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
                    .finally(() => { setBusy(false) })
                }}
              >
                {model.name}
              </button>
            ))}
        </div>
        {(providers.providers.find((p) => p.id === providers.activeProviderId)?.models ?? []).length === 0 ? (
          <div className="hint">当前提供方还没有模型：先在它那一行点「获取模型」，勾选要用的模型保存。</div>
        ) : null}
      </div>
    </>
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
