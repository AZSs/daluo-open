/**
 * 设置面板「提供方」页（旧页面 `page.js:1560-2050` 的 `pv*` 一族的呈现层）。
 *
 * 三个事实源，各归各：
 *   · `GET /provider`（`catalog`）→ 提供方列表、凭证配没配（**只显示配没配 + 尾四位**）、
 *     当前进程在用哪条、连接来源；
 *   · `GET /models`（`groups`）→ 目录现状（分组 / baseUrl / 失败原因）；
 *   · 本页草稿（`draft`）→ 右栏编辑；点「保存」才整条发上去（中途各存各的会留下半截状态）。
 *
 * 密钥**只写不读**：草稿里 `apiKey` 永远从空串开始，留空 = 不改动；眼睛钮只切换你自己刚输入那串的
 * 可见性——它不会把服务端没给的密钥变出来。
 *
 * class/id 全部沿用旧页面（`.pvtoolbar/.pvsplits/.pvside/.pvdetail/.pvcard/.pvfield/...`）。
 */
import { useEffect, useState, type ReactNode } from 'react'

import type { ModelGroup } from '../lib/types.ts'

import {
  blankProviderDraft,
  credentialText,
  initialProviderView,
  providerCatalogNote,
  providerConnectionNote,
  providerDraftOf,
  providerKeyPlaceholder,
  providerRunningText,
  type ProviderCatalog,
  type ProviderDraft,
} from './provider.ts'
import { windowBadge } from './model.ts'

export interface ProviderPageProps {
  hidden: boolean
  catalog: ProviderCatalog | null
  /** `GET /models` 的分组（目录现状）。 */
  groups: readonly ModelGroup[]
  loadError: string | null
  testText: string | null
  testOk: boolean
  testing: boolean
  onRefresh: () => void
  onSave: (draft: ProviderDraft) => void
  onTest: (draft: ProviderDraft) => void
  onActivate: (id: string, name: string) => void
  onRemove: (id: string, name: string) => void
}

export function ProviderPage({
  hidden,
  catalog,
  groups,
  loadError,
  testText,
  testOk,
  testing,
  onRefresh,
  onSave,
  onTest,
  onActivate,
  onRemove,
}: ProviderPageProps): ReactNode {
  const initial = initialProviderView(catalog)
  const [selectedId, setSelectedId] = useState<string | null>(initial.selectedId)
  const [draft, setDraft] = useState<ProviderDraft>(initial.draft)
  // 删除是两段式（旧页面同款：第一次点只是「上膛」，第二次才真删）——配置删了不会自动回来。
  const [removeArmed, setRemoveArmed] = useState(false)

  // 目录变了（刷新/保存/设为当前之后）= 服务端事实变了：重算选中态与草稿（草稿是派生视图，不是真相）。
  useEffect(() => {
    const next = initialProviderView(catalog)
    setSelectedId(next.selectedId)
    setDraft(next.draft)
  }, [catalog])

  const selectProvider = (id: string | null): void => {
    setSelectedId(id)
    setRemoveArmed(false)
    const entry = catalog === null ? undefined : catalog.providers.find((item) => item.id === id)
    setDraft(entry === undefined ? blankProviderDraft() : providerDraftOf(entry))
  }

  const update = (patch: Partial<ProviderDraft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }))
  }

  return (
    <div className="setpage" id="setpage-provider" role="tabpanel" aria-labelledby="setnav-provider" hidden={hidden}>
      <div className="pvtoolbar">
        <div>
          <p className="pvtitle">模型提供方</p>
          <p className="pvsub">管理自定义模型供应商，配置后可在聊天时选择使用。</p>
        </div>
        <div className="pvactions">
          <button className="btn" id="pv-refresh" type="button" title="重读提供方列表（配置可能被别处改过）" onClick={onRefresh}>
            刷新
          </button>
          <button className="btn" id="pv-add" type="button" title="新增一个提供方" onClick={() => selectProvider(null)}>
            ＋ 添加供应商
          </button>
        </div>
      </div>

      {catalog === null ? (
        <div className="fnote" id="pv-note" data-state={loadError === null ? undefined : 'fail'}>
          {loadError ?? '读取中…'}
        </div>
      ) : (
        <>
          <div className="setsub">
            当前进程在用：<b id="pv-running">{providerRunningText(catalog)}</b>
          </div>
          <div className="pvside-note fnote" id="pv-note">
            {providerConnectionNote(catalog)}
          </div>
          <div className="pvsplits">
            <div className="pvside">
              <div className="pvsidegroup">提供方</div>
              <div id="pv-list" className="pvlist">
                {catalog.providers.map((entry) => (
                  <button
                    key={entry.id}
                    className="pvsideitem"
                    type="button"
                    role="option"
                    aria-selected={entry.id === selectedId}
                    onClick={() => selectProvider(entry.id)}
                  >
                    <span className="pvsidename">{entry.name}</span>
                    {entry.id === catalog.activeProviderId ? <span className="pvmark">当前</span> : null}
                    <span className="pvbadge">{entry.apiKeySet ? '有凭证' : '没凭证'}</span>
                  </button>
                ))}
                {draft.id === undefined ? (
                  <button className="pvsideitem" type="button" role="option" aria-selected>
                    <span className="pvsidename">{draft.name === '' ? '新提供方' : draft.name}</span>
                    <span className="pvbadge">未保存</span>
                  </button>
                ) : null}
                {catalog.providers.length === 0 ? (
                  <div className="pvempty">还没有提供方——点右上「＋ 添加供应商」。</div>
                ) : null}
              </div>
            </div>
            <div className="pvdetail" id="pv-detail">
              <div className="pvcard">
                  <div className="pvcardhead">
                    <span className="pvcardname">{draft.name === '' ? '新提供方' : draft.name}</span>
                    <button
                      className="pvswitch"
                      type="button"
                      role="switch"
                      aria-checked={draft.enabled}
                      aria-label="启用这个提供方（关掉的不能被设为当前）"
                      title="启用这个提供方（关掉的不能被设为当前）"
                      onClick={() => update({ enabled: !draft.enabled })}
                    />
                  </div>

                  <div className="pvfield">
                    <span className="pvlabel">名称</span>
                    <div className="pvinputrow">
                      <input
                        className="pvinput"
                        type="text"
                        spellCheck={false}
                        placeholder="留空用地址的 host"
                        aria-label="提供方名称"
                        value={draft.name}
                        onChange={(event) => update({ name: event.target.value })}
                      />
                    </div>
                  </div>

                  <div className="pvfield">
                    <span className="pvlabel">接口地址（Base URL）</span>
                    <div className="pvinputrow">
                      <input
                        className="pvinput"
                        type="text"
                        spellCheck={false}
                        placeholder="OpenAI 兼容地址（通常以 /v1 结尾）"
                        aria-label="接口地址 Base URL"
                        value={draft.baseUrl}
                        onChange={(event) => update({ baseUrl: event.target.value })}
                      />
                    </div>
                  </div>

                  <div className="pvfield">
                    <span className="pvlabel">接口格式</span>
                    <div className="pvreadonly" title="传输层目前只实现了这一种。Anthropic Messages（/v1/messages）等格式还没做——所以这里不给可选项">
                      OpenAI 兼容（chat/completions）
                    </div>
                    <div className="fnote">只实现了一种格式，所以这里是一个事实而不是选项：Anthropic Messages 等还没做。</div>
                  </div>

                  <div className="pvfield">
                    <span className="pvlabel">API 密钥</span>
                    <div className="pvinputrow">
                      <input
                        className="pvinput"
                        type="password"
                        spellCheck={false}
                        autoComplete="off"
                        aria-label="API 密钥"
                        value={draft.apiKey}
                        placeholder={providerKeyPlaceholder(draft)}
                        onChange={(event) => update({ apiKey: event.target.value })}
                      />
                    </div>
                    <div className="fnote">{credentialText(draft.apiKeySet, draft.apiKeyHint)}——留空就是不改动</div>
                  </div>

                  <div className="pvmodelshead">
                    <span className="pvlabel">模型列表</span>
                    <span className="fnote">{draft.models.length} 个</span>
                  </div>
                  <div className="pvmodel">
                    {draft.models.length === 0 ? (
                      <div className="pvmempty">还没有模型。</div>
                    ) : (
                      draft.models.map((model) => (
                        <div className="pvmodelrow" key={model.name}>
                          <span className="pvmname">{model.name}</span>
                          {windowBadge(model.contextWindowTokens) === '' ? (
                            <span className="pvbadge">窗口未声明</span>
                          ) : (
                            <span
                              className="pvbadge"
                              title={`声明的上下文窗口：${model.contextWindowTokens} token（会话用这个模型时按它算压缩阈值）`}
                            >
                              {windowBadge(model.contextWindowTokens)}
                            </span>
                          )}
                          {model.enabled ? null : <span className="pvbadge" data-tone="off">已关闭</span>}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="pvcardfoot">
                    <button className="btn" id="pv-test" type="button" disabled={testing} onClick={() => onTest(draft)}>
                      {testing ? '测试中…' : '测试连接'}
                    </button>
                    {draft.id === undefined ? null : (
                      <button
                        className="btn"
                        id="pv-activate"
                        type="button"
                        disabled={catalog.activeProviderId === draft.id || !draft.enabled}
                        title={draft.enabled ? '设为当前提供方' : '这个提供方已关闭：先打开它'}
                        onClick={() => onActivate(draft.id ?? '', draft.name)}
                      >
                        {catalog.activeProviderId === draft.id ? '当前在用' : '设为当前'}
                      </button>
                    )}
                    {draft.id === undefined ? null : (
                      <button
                        className="btn"
                        id="pv-remove"
                        type="button"
                        data-armed={removeArmed ? '1' : undefined}
                        title={removeArmed ? '再点一次就真的删除这条提供方的配置' : '删除这条提供方（会再问一次）'}
                        onClick={() => {
                          if (!removeArmed) {
                            setRemoveArmed(true)
                            return
                          }
                          setRemoveArmed(false)
                          if (draft.id !== undefined) onRemove(draft.id, draft.name)
                        }}
                      >
                        {removeArmed ? '确认删除？' : '删除'}
                      </button>
                    )}
                    <button className="btn" id="pv-save" type="button" onClick={() => onSave(draft)}>
                      保存
                    </button>
                    <button className="btn" id="pv-cancel" type="button" onClick={() => selectProvider(selectedId)}>
                      取消
                    </button>
                    <span className="pvfootnote">保存后立刻生效：下一轮就用新连接，在跑的那一轮不打断</span>
                  </div>
                <div className="fnote" id="pv-testresult" data-state={testOk ? 'ok' : 'fail'}>
                  {testText ?? ''}
                </div>
              </div>
            </div>
          </div>

          <div className="pvmodelshead">
            <span className="pvlabel">目录现状（按提供方分组）</span>
          </div>
          <div className="pvmodel" id="pv-catalog">
            {groups.length === 0 ? (
              <div className="pvmempty">{providerCatalogNote(groups, catalog.providers.length)}</div>
            ) : (
              <>
                {groups.map((group) => (
                  <div className="pvmodelrow" key={group.id}>
                    <span className="pvmname" title={group.baseUrl}>
                      {group.name}
                    </span>
                    {group.active ? <span className="pvbadge">当前提供方</span> : null}
                    <span className="pvbadge">{group.models.length} 个模型</span>
                    <span className="fnote">{group.baseUrl === '' ? '（没有 baseUrl）' : group.baseUrl}</span>
                  </div>
                ))}
                <div className="fnote">{providerCatalogNote(groups, catalog.providers.length)}</div>
                {groups
                  .filter((group) => group.failure !== undefined)
                  .map((group) => (
                    <div className="fnote" key={`${group.id}:failure`} data-state="fail">
                      目录取不到：{group.name}：{group.failure ?? ''}
                    </div>
                  ))}
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
