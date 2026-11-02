/**
 * 模型页（`spec/web-frontend.md` 第 6 步）：**分组目录 + 当前/默认 + 切换**。
 *
 * 数据取 `store.models`（`GET /models` 的 `groups`，每组一条提供方；失败原因在 `group.failure`）、
 * `store.currentModel`、`store.defaultModel`。切换走 `store.switchModel(provider, providerName, model)`
 * ——它一个请求同时给 {provider, model}，并把服务端的 `found`/`defaultSaved` 如实转出（不自己拼一套）。
 *
 * 目录取不到时**如实说**（不画空表，也不编模型名）：`catalogSummary` 是那句话的唯一来源。
 */
import { useEffect, useState, type ReactNode } from 'react'

import type { ModelGroup } from '../lib/types.ts'

import {
  catalogSummary,
  currentModelText,
  defaultModelText,
  modelGroupsView,
  type ModelGroupView,
  type ModelRowView,
} from './model.ts'
import { SetRow } from './parts.tsx'

export interface ModelsPageProps {
  hidden: boolean
  groups: readonly ModelGroup[]
  current: string | null
  defaultModel: string | null
  onSwitch: (group: ModelGroupView, model: ModelRowView) => void
  onRefresh: () => void
  onSaveDefault: (model: string) => void
}

export function ModelsPage({
  hidden,
  groups,
  current,
  defaultModel,
  onSwitch,
  onRefresh,
  onSaveDefault,
}: ModelsPageProps): ReactNode {
  const views = modelGroupsView(groups, current, defaultModel)
  const 平表: string[] = []
  for (const view of views) for (const row of view.rows) if (!平表.includes(row.name)) 平表.push(row.name)
  if (current !== null && current !== '' && !平表.includes(current)) 平表.push(current)
  if (defaultModel !== null && defaultModel !== '' && !平表.includes(defaultModel)) 平表.push(defaultModel)

  const [draftDefault, setDraftDefault] = useState(defaultModel ?? '')
  useEffect(() => {
    setDraftDefault(defaultModel ?? '')
  }, [defaultModel])

  return (
    <div className="setpage" id="setpage-models" role="tabpanel" aria-labelledby="setnav-models" hidden={hidden}>
      <div className="pvtoolbar">
        <div>
          <p className="pvtitle">模型</p>
          <p className="pvsub">会话用哪个模型：点目录里的「切到它」；默认跟着最近一次切换走（服务端同时存下）。</p>
        </div>
        <div className="pvactions">
          <button className="btn" id="set-model-refresh" type="button" onClick={onRefresh}>
            刷新目录
          </button>
        </div>
      </div>

      <div className="pvmodelshead">
        <span className="pvlabel">目录（按提供方分组）</span>
      </div>
      {views.length === 0 ? (
        <div className="pvmempty" id="set-model-catalog-failure">
          {catalogSummary(groups, current, defaultModel)}
        </div>
      ) : (
        views.map((view) => (
          <div className="pvmodel" key={view.id}>
            <div className="pvmodelrow">
              <span className="pvmname" title={view.baseUrl}>
                {view.name}
              </span>
              {view.active ? <span className="pvbadge">当前提供方</span> : null}
              <span className="pvbadge">{view.rows.length} 个模型</span>
              <span className="fnote">{view.baseUrl === '' ? '（没有 baseUrl）' : view.baseUrl}</span>
            </div>
            {view.failure === undefined ? null : <div className="fnote" data-state="fail">目录取不到：{view.failure}</div>}
            {view.rows.length === 0 ? (
              <div className="pvmempty">这家没给可用模型（目录为空或都被关掉了）。</div>
            ) : (
              view.rows.map((row) => (
                <div className="pvmodelrow" key={`${view.id}:${row.name}`}>
                  <span className="pvmname">{row.name}</span>
                  {row.badge === '' ? null : (
                    <span className="pvbadge" title={`声明的上下文窗口：${row.contextWindowTokens} token（会话用这个模型时按它算压缩阈值）`}>
                      {row.badge}
                    </span>
                  )}
                  {row.current ? <span className="pvbadge">本会话当前</span> : null}
                  {row.isDefault ? <span className="pvbadge">默认</span> : null}
                  <button
                    className="btn"
                    type="button"
                    disabled={row.current}
                    title={row.current ? '已经是本会话当前模型' : `切到 ${view.name} / ${row.name}`}
                    onClick={() => onSwitch(view, row)}
                  >
                    切到它
                  </button>
                </div>
              ))
            )}
          </div>
        ))
      )}

      <div className="pvmodelshead">
        <span className="pvlabel">会话用的模型</span>
      </div>
      <SetRow label="本会话当前">
        <span className="setctl">
          <b id="set-model-current">{currentModelText(current)}</b>
        </span>
      </SetRow>
      <SetRow label="新会话默认">
        <span className="setctl">
          <select
            className="setselect"
            id="set-model-default"
            aria-label="新会话默认模型"
            value={draftDefault}
            onChange={(event) => setDraftDefault(event.target.value)}
          >
            {draftDefault === '' ? <option value="">（还没有可选的模型）</option> : null}
            {平表.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <button
            className="btn"
            id="set-model-save"
            type="button"
            disabled={draftDefault === ''}
            onClick={() => onSaveDefault(draftDefault)}
          >
            保存为默认
          </button>
          <span className="fnote" id="set-model-savehint">
            {defaultModel === null ? '服务端还没给默认值' : `当前默认 ${defaultModelText(defaultModel)}`}
          </span>
        </span>
      </SetRow>
      <SetRow label="可用清单">
        <span className="setctl">
          <span className="fnote" id="set-model-catalog">
            {catalogSummary(groups, current, defaultModel)}
          </span>
        </span>
      </SetRow>
    </div>
  )
}
