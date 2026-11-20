import { useCallback, useEffect, useState } from 'react'

import { fetchPlugins, togglePlugin, type PluginCardData, type PluginsData } from '../api.ts'
import { fetchPluginUi, savePluginUi, type PluginUiRowData } from '../pluginUiApi.ts'
import { 分类标签, 计数文案, 过滤插件, 启停提示, 状态标签, 用户插件空态 } from '../pluginPageText.ts'
import { 初始草稿, 密钥状态, 行控件, 行值文案, 校验草稿 } from '../pluginUiForm.ts'

/**
 * 设置 → 插件（模块 11；用户定稿「整页，但需要有类似的内置插件，立即生效，内置插件不允许停止」）。
 *
 * 三块：**内置插件**（注册表 + 内置决策，开关锁死、只读详情）、**用户插件**（可启停，写设置 +
 * 下一条消息重新装配 = 立即生效，不重启 serve）、**空态/失败**（没配 vs 读失败分开说，失败照抄 loader 原话）。
 *
 * 详情为什么默认收起：第一眼要回答「装了什么、从哪来、装没装上」；贡献面 / 装载日志是第二眼信息。
 */
export function PluginSettings() {
  const [data, setData] = useState<PluginsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const 载入 = useCallback(async (): Promise<void> => {
    try {
      setData(await fetchPlugins())
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void 载入()
  }, [载入])

  /**
   * 插件设置行（`/plugin-ui`，`spec/plugin-ui.md`）：与插件清单**分开拉**——装配失败时插件清单要能
   * 显示 loader 原话，不能被设置行的 500 连坐（反之亦然）。行值以服务端为准，每次保存后重拉。
   */
  const [uiRows, setUiRows] = useState<readonly PluginUiRowData[] | null>(null)
  const [uiError, setUiError] = useState<string | null>(null)
  const [uiNotice, setUiNotice] = useState<string | null>(null)
  const 载入行 = useCallback(async (): Promise<void> => {
    try {
      setUiRows((await fetchPluginUi()).rows)
      setUiError(null)
    } catch (cause) {
      setUiError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])
  useEffect(() => {
    void 载入行()
  }, [载入行])

  const 保存行 = async (id: string, value: boolean | string): Promise<void> => {
    if (busy !== null) return
    setBusy(`row:${id}`)
    try {
      await savePluginUi(id, value)
      setUiNotice(`已保存：${id}`)
      setUiError(null)
      await 载入行() // 以服务端为准（secret 行回执不含明文，configured 要重拉才准）
    } catch (cause) {
      setUiError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  const 切换 = async (card: PluginCardData): Promise<void> => {
    if (card.locked || busy !== null) return
    const 启用 = card.state === 'disabled'
    setBusy(card.id)
    try {
      await togglePlugin(card.id, 启用)
      setNotice(启停提示(card.id, 启用))
      setError(null)
      await 载入()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  if (error !== null) {
    return (
      <div className="err-bar">
        <span className="warn">⚠</span>
        <span className="grow">插件列表读不出来：{error}</span>
        <button className="btn" onClick={() => { void 载入() }}>重试</button>
      </div>
    )
  }
  if (data === null) {
    return <div className="set-title"><h2>插件</h2><span className="muted">正在读取当前装配…</span></div>
  }
  if (!data.ok) {
    return (
      <>
        <div className="set-title"><h2>插件</h2><span className="muted">装配失败 · 失败行不隐藏、不改写原因</span></div>
        <div className="err-bar"><span className="warn">⚠</span><span className="grow">{data.error ?? '装配失败'}</span><button className="btn" onClick={() => { void 载入() }}>重试</button></div>
        <div className="card">
          <h3>装载失败的行</h3>
          <div className="sub">loader 原话照抄（来源 + 原因）。修好配置后重启 serve 或重新装配。</div>
          {(data.rows ?? []).map((row) => (
            <div key={row.id} className="plug-logline">
              <code>{row.id}</code><span className="plug-src">{row.source}</span>
              <span className="plug-bad">{row.detail ?? row.state}</span>
            </div>
          ))}
        </div>
      </>
    )
  }

  const builtin = 过滤插件(data.builtin ?? [], query)
  const user = 过滤插件(data.user ?? [], query)
  return (
    <div className="plug-page">
      <div className="set-title"><h2>插件</h2><span className="muted">装配审计 · 与 agent 实际吃到的是同一份</span></div>
      <div className="plug-head">
        <span className="plug-dot" aria-hidden="true" />
        <span><b>{计数文案(data.counts)}</b></span>
        <span className="grow" />
        <span className="plug-locknote">🔒 内置插件不允许停止</span>
        <span className="plug-effective">启停立即生效（下一条消息起）</span>
        <button className="btn" onClick={() => { void 载入() }}>刷新</button>
      </div>
      <div className="plug-sources">
        <span>来源：</span>
        {(data.sources ?? []).length === 0
          ? <span>没有用户插件配置（daluo.plugins.ts / DALUO_PLUGINS_FILE / DALUO_PLUGINS）</span>
          : (data.sources ?? []).map((source) => <code key={source}>{source}</code>)}
      </div>
      {notice === null ? null : (
        <div className="save-bar"><span>✓</span><span className="grow">{notice}</span><button className="btn" onClick={() => { setNotice(null) }}>知道了</button></div>
      )}

      <div className="plug-group">
        <h3>插件设置 <span className="plug-count">{uiRows === null ? '…' : uiRows.length}</span></h3>
        <div className="sub">插件自己注册的设置行（宿主渲染，插件只交 get/set）。密钥行不回显明文，只显示「已设置 / 未设置」。</div>
        {uiError === null ? null : (
          <div className="err-bar"><span className="warn">⚠</span><span className="grow">{uiError}</span><button className="btn" onClick={() => { void 载入行() }}>重试</button></div>
        )}
        {uiNotice === null ? null : (
          <div className="save-bar"><span>✓</span><span className="grow">{uiNotice}</span><button className="btn" onClick={() => { setUiNotice(null) }}>知道了</button></div>
        )}
        {uiRows === null ? (
          <div className="plug-empty">正在读取插件设置行…</div>
        ) : uiRows.length === 0 ? (
          <div className="plug-empty">没有插件注册设置行（装带设置面的插件后出现在这里）。</div>
        ) : (
          <div className="plug-rows">
            {uiRows.map((row) => (
              <PluginUiRowInput key={row.id} row={row} busy={busy} onSave={(value) => { void 保存行(row.id, value) }} />
            ))}
          </div>
        )}
      </div>
      <div className="plug-search">
        <span aria-hidden="true">⌕</span>
        <input value={query} onChange={(event) => { setQuery(event.target.value) }} placeholder="按 id / 名称 / 职责筛选插件…" aria-label="筛选插件" />
        {query === '' ? null : <button className="ghost" onClick={() => { setQuery('') }}>清空</button>}
      </div>

      <div className="plug-group">
        <h3>内置插件 <span className="plug-count">{builtin.length}</span></h3>
        <div className="sub">三条贡献面的接缝 + 安全/省钱硬闸；只读详情，开关锁定。</div>
        <div className="plug-grid">
          {builtin.map((card) => (
            <PluginCardView key={card.id} card={card} busy={busy} onToggle={() => { void 切换(card) }} />
          ))}
        </div>
      </div>

      <div className="plug-group">
        <h3>用户插件 <span className="plug-count">{user.length}</span></h3>
        <div className="sub">来自 daluo.plugins.ts / DALUO_PLUGINS_FILE / DALUO_PLUGINS；只有这里能启停。</div>
        {user.length === 0 ? (
          <div className="plug-empty">{用户插件空态(query)}</div>
        ) : (
          <div className="plug-grid">
            {user.map((card) => (
              <PluginCardView key={card.id} card={card} busy={busy} onToggle={() => { void 切换(card) }} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function PluginCardView({ card, busy, onToggle }: {
  readonly card: PluginCardData
  readonly busy: string | null
  readonly onToggle: () => void
}) {
  const [open, setOpen] = useState(false)
  const 可停 = !card.locked
  const 已停 = card.state === 'disabled'
  return (
    <div className={`plug-card${已停 ? ' off' : ''}${open ? ' open' : ''}`}>
      <div className="plug-card-main">
        <span className={`plug-ico ${card.kind}`} aria-hidden="true">{card.kind === 'registry' ? '◇' : card.kind === 'builtin' ? '⛨' : '✧'}</span>
        <div className="plug-body">
          <div className="plug-title">
            <span className="plug-name">{card.title}</span>
            <span className={`plug-tag ${card.kind}`}>{分类标签(card.kind)}</span>
            <span className={`plug-state ${card.state}`}>{状态标签(card.state)}</span>
          </div>
          <div className="plug-slug">{card.id}</div>
          {card.description === '' ? null : <div className="plug-desc">{card.description}</div>}
        </div>
        {可停 ? (
          <button
            className={`plug-switch${已停 ? '' : ' on'}${busy === card.id ? ' busy' : ''}`}
            role="switch"
            aria-checked={!已停}
            aria-label={`${已停 ? '启用' : '停用'} ${card.title}`}
            disabled={busy !== null}
            onClick={onToggle}
            title={busy !== null ? '正在写设置…' : (已停 ? '启用（下一条消息起生效）' : '停用（下一条消息起生效）')}
          ><span aria-hidden="true" /></button>
        ) : (
          <span className="plug-switch locked" title="内置插件不允许停止" aria-hidden="true"><span aria-hidden="true" /></span>
        )}
        <button className="plug-expand" onClick={() => { setOpen((value) => !value) }} aria-expanded={open} aria-label="展开详情">
          <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
      </div>
      {open ? (
        <div className="plug-detail">
          <div className="plug-kv"><span>来源</span><code>{card.source}</code></div>
          <div className="plug-kv"><span>装配顺序</span><code>#{card.order}</code></div>
          {card.pageUrl === undefined ? null : (
            <div className="plug-kv"><span>页面入口</span><a href={card.pageUrl} target="_blank" rel="noopener noreferrer">{card.pageUrl} ↗</a></div>
          )}
          {card.contributions.length === 0 ? null : (
            <div className="plug-contrib">
              <span>贡献面</span>
              {card.contributions.map((item) => (
                <div key={`${item.type}:${item.value}`} className="plug-contrib-line">
                  <b>{item.type}</b><code>{item.value}</code>{item.note === undefined ? null : <span>{item.note}</span>}
                </div>
              ))}
            </div>
          )}
          <div className="plug-kv"><span>装载日志</span><code className={card.state === 'failed' ? 'bad' : ''}>{card.log}</code></div>
          {card.detail === undefined ? null : <div className="plug-kv"><span>原因</span><code className="bad">{card.detail}</code></div>}
          {可停 ? null : <div className="plug-lockhint">🔒 内置插件不允许停止（用户定稿）：要改行为请改它的配置，而不是停掉它。</div>}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 一行插件设置（`spec/plugin-ui.md` 的 text/secret 扩）：控件由 kind 决定。
 *
 * `text`/`secret` 用本地草稿（用户输入中不每键都提交）；提交后**重拉**，值以服务端为准。
 * `secret` 的占位符只说「已设置 / 未设置」——页面从头到尾不持有明文。
 */
function PluginUiRowInput({ row, busy, onSave }: {
  readonly row: PluginUiRowData
  readonly busy: string | null
  readonly onSave: (value: boolean | string) => void
}) {
  const 控件 = 行控件(row.kind)
  const [草稿, set草稿] = useState(() => 初始草稿(row))
  const 忙碌 = busy === `row:${row.id}`

  // 重拉后同步 text 草稿（以服务端为准）；secret 永不回填。
  useEffect(() => {
    if (row.kind === 'text') set草稿(初始草稿(row))
  }, [row])

  const 草稿问题 = 控件 === 'text' || 控件 === 'secret' ? 校验草稿(row, 草稿) : undefined
  const 状态 = 行值文案(row)

  return (
    <div className="plug-row">
      <div className="plug-row-label">
        <b>{row.label}</b>
        <code>{row.id}</code>
      </div>
      {row.note === undefined ? null : <div className="plug-row-note">{row.note}</div>}
      <div className="plug-row-ctl">
        {控件 === 'switch' ? (
          <button
            className={`plug-switch${row.value === true ? ' on' : ''}${忙碌 ? ' busy' : ''}`}
            role="switch"
            aria-checked={row.value === true}
            aria-label={row.label}
            disabled={busy !== null}
            onClick={() => { onSave(row.value !== true) }}
            title="立即生效（服务端为准）"
          ><span aria-hidden="true" /></button>
        ) : null}
        {控件 === 'seg' ? (
          <select
            className="plug-select"
            value={typeof row.value === 'string' ? row.value : ''}
            disabled={busy !== null}
            onChange={(event) => { onSave(event.target.value) }}
            aria-label={row.label}
          >
            {(row.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        ) : null}
        {控件 === 'text' ? (
          <>
            <input
              className="plug-input"
              value={草稿}
              disabled={busy !== null}
              onChange={(event) => { set草稿(event.target.value) }}
              aria-label={row.label}
            />
            <button className="btn" disabled={busy !== null || 草稿问题 !== undefined} onClick={() => { onSave(草稿) }}>保存</button>
          </>
        ) : null}
        {控件 === 'secret' ? (
          <>
            <input
              className="plug-input"
              type="password"
              value={草稿}
              placeholder={密钥状态(row.configured)}
              disabled={busy !== null}
              onChange={(event) => { set草稿(event.target.value) }}
              aria-label={row.label}
            />
            <button className="btn" disabled={busy !== null || 草稿 === '' || 草稿问题 !== undefined} onClick={() => { onSave(草稿) }}>保存</button>
            <button className="ghost" disabled={busy !== null} onClick={() => { onSave('') }} title="清空这个密钥（空串 = 清除）">清除</button>
          </>
        ) : null}
        {控件 === 'unsupported' ? <span className="muted">不认识的行类型（{row.kind}），只读</span> : null}
        <span className={`plug-row-state${忙碌 ? ' busy' : ''}`}>{忙碌 ? '保存中…' : 状态}</span>
      </div>
      {草稿问题 === undefined ? null : <div className="plug-row-note bad">{草稿问题}</div>}
    </div>
  )
}
