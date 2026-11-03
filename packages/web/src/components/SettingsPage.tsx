import { useEffect, useState } from 'react'

import {
  fetchModels, fetchProviders, fetchSettings, providerOp, saveSettings, setModel, setSessionProfile, testProvider,
  type ModelsData, type ProviderData, type ProviderModelData, type ProvidersData, type SettingsData,
} from '../api.ts'

type Section = 'appearance' | 'providers' | 'profile' | 'about'
type 权限档 = 'read-only' | 'workspace' | 'danger-full'

const 档名: Record<权限档, string> = { 'read-only': '只读', workspace: '可写工作区', 'danger-full': '完全放开' }
const 档序: Record<权限档, number> = { 'read-only': 0, workspace: 1, 'danger-full': 2 }
const 档说明: Record<权限档, string> = {
  'read-only': '只读文件与跑只读命令；任何写/执行都被拒。',
  workspace: '工作区内可写；越界写、危险命令需要确认。',
  'danger-full': '不限路径；每条命令都按高风险问一次。别在重要仓库里开。',
}

interface SettingsPageProps {
  /** 返回会话（设置是整页视图，不是弹层）。 */
  readonly onClose: () => void
  /** 当前打开的会话（`/session-model`、`/session-profile` 用）；null = 还没选会话。 */
  readonly session: string | null
  /** 当前会话的权限档（`/thread` 的 `profile`）；undefined = 跟随缺省档。 */
  readonly sessionProfile: 权限档 | undefined
  readonly onTheme: (theme: 'light' | 'dark') => void
}

/** 设置（模块 7）：整页 + 左分节导航；**多套提供方**各自可配、可切、可测。 */
export function SettingsPage({ onClose, session, sessionProfile, onTheme }: SettingsPageProps) {
  const [section, setSection] = useState<Section>('appearance')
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
    <div className="settings">
      <div className="set-nav">
        <div className="gtitle">设置</div>
        {([
          ['◐', '外观', 'appearance'],
          ['◇', '模型与提供方', 'providers'],
          ['⛨', '权限档', 'profile'],
          ['ⓘ', '关于', 'about'],
        ] as const).map(([icon, label, key]) => (
          <button key={key} className={section === key ? 'on' : ''} onClick={() => { setSection(key) }}>
            <span className="g">{icon}</span>{label}
          </button>
        ))}
        <div style={{ marginTop: 'auto', padding: '10px 8px 0' }}>
          <button className="btn" onClick={onClose}>← 返回会话</button>
        </div>
      </div>

      <div className="set-body">
        {error === null ? null : (
          <div className="err-bar"><span className="warn">⚠</span><span className="grow">{error}</span><button className="btn" onClick={() => { void 刷新() }}>重试</button></div>
        )}
        {notice === null ? null : (
          <div className="save-bar"><span>✓</span><span className="grow">{notice}</span><button className="btn" onClick={() => { setNotice(null) }}>知道了</button></div>
        )}

        {section === 'appearance' ? (
          <外观节 p={{ settings, 保存设置, onTheme }} />
        ) : section === 'providers' ? (
          <提供方节 p={{ providers, models, session, 刷新, setError, setNotice }} />
        ) : section === 'profile' ? (
          <权限节 p={{ settings, session, sessionProfile, setError, setNotice }} />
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
      const result = await testProvider({ id: provider.id })
      set测试结果((current) => ({
        ...current,
        [provider.id]: result.ok ? `连通 ✓ ${String(result.ms)}ms · ${String(result.models ?? 0)} 个模型` : `失败：${result.error ?? '未知原因'}`,
      }))
    } catch (cause) {
      set测试结果((current) => ({ ...current, [provider.id]: cause instanceof Error ? cause.message : String(cause) }))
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
              <div key={provider.id} className={provider.id === providers.activeProviderId ? 'model on' : 'model'}>
                <div style={{ minWidth: 0 }}>
                  <div><span className="nm">{provider.name}</span>
                    {provider.id === providers.activeProviderId ? <span className="pill" style={{ marginLeft: 8 }}>当前</span> : null}
                    {provider.enabled ? null : <span className="pill" style={{ marginLeft: 8 }}>已关闭</span>}
                  </div>
                  <div className="tagm" style={{ marginLeft: 0 }}>{provider.baseUrl} · {provider.models.length} 个模型 · 密钥{provider.apiKeySet ? ` 已配置 · …${provider.apiKeyHint}` : ' 未配置'}</div>
                  {测试结果[provider.id] === undefined ? null : <div className="hint">{测试结果[provider.id]}</div>}
                </div>
                <span className="tagm" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button className="btn" disabled={busy} onClick={() => { void 测试(provider) }}>测试</button>
                  <button className="btn" disabled={busy} onClick={() => { void 获取模型(provider) }}>获取模型</button>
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
              </div>
            ))}
          </div>
        )}
        {选择器 === null ? null : (
          <div className="picker">
            <div className="picker-head">
              <b>{选择器.name}</b>
              <span>· 接口返回 {选择器.全部.length} 个模型 · 已选 {选择器.选中.length}</span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <button className="btn" onClick={() => { set选择器({ ...选择器, 选中: 选择器.全部 }) }}>全选</button>
                <button className="btn" onClick={() => { set选择器({ ...选择器, 选中: [] }) }}>清空</button>
              </span>
            </div>
            <input
              className="picker-search"
              value={选择器.过滤}
              placeholder="筛选模型名…"
              onChange={(event) => { set选择器({ ...选择器, 过滤: event.target.value }) }}
            />
            <div className="picker-list">
              {选择器.全部
                .filter((name) => 选择器.过滤 === '' || name.toLowerCase().includes(选择器.过滤.toLowerCase()))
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
            </div>
            <div className="section-actions">
              <button className="btn" onClick={() => { set选择器(null) }}>取消</button>
              <button className="btn primary" disabled={busy} onClick={() => { void 保存选中模型() }}>保存勾选的 {选择器.选中.length} 个</button>
            </div>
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

/* ── 权限档 ───────────────────────────────────────────────── */

function 权限节({ p }: {
  readonly p: {
    readonly settings: SettingsData | null
    readonly session: string | null
    readonly sessionProfile: 权限档 | undefined
    readonly setError: (value: string | null) => void
    readonly setNotice: (value: string | null) => void
  }
}) {
  const { settings, session, sessionProfile, setError, setNotice } = p
  const [busy, setBusy] = useState(false)
  const 当前 = sessionProfile ?? settings?.profile ?? null
  const 切档 = async (profile: 权限档): Promise<void> => {
    if (session === null) {
      setError('先打开一个会话再切档（会话级覆盖要写进那条会话的日志）')
      return
    }
    setBusy(true)
    try {
      await setSessionProfile(session, profile)
      setNotice(`已切到「${档名[profile]}」，下一轮请求生效`)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="set-title"><h2>权限档</h2><span className="muted">缺省档由启动环境决定；会话内只能升档</span></div>
      <div className="card">
        <h3>当前：{当前 === null ? '未声明（跟随启动环境）' : 档名[当前]}{sessionProfile === undefined ? '' : ' · 会话内覆盖'}</h3>
        <div className="sub">写操作问一次；破坏性命令升红档再问。切档写 `policy/profile` 事件，下一轮请求生效。</div>
        <div className="level">
          {(['read-only', 'workspace', 'danger-full'] as const).map((profile) => {
            const 可点 = session !== null && (当前 === null || 档序[profile] > 档序[当前])
            return (
              <button key={profile} className={
                (当前 === profile ? 'lv on' : 'lv') + (可点 ? ' clickable' : '')
              } disabled={busy || !可点} onClick={() => { void 切档(profile) }}>
                <span className="dot">{当前 === profile ? '✓' : ''}</span>
                <span className="txt"><b>{profile} · {档名[profile]}</b><span>{档说明[profile]}</span></span>
              </button>
            )
          })}
        </div>
        {session === null ? <div className="hint">还没打开会话：先回会话列表选一条，再回来切会话档。</div> : <div className="hint">只能升档：降档改的是缺省档（由启动参数决定），不在会话里做。</div>}
      </div>
      <div className="card">
        <h3>缺省档</h3>
        <div className="field"><span className="k">启动环境 profile</span><span className="v">{settings?.profile ?? '未声明'}</span></div>
        <div className="field"><span className="k">设置文件</span><span className="v">{settings?.file ?? '—'}</span></div>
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
