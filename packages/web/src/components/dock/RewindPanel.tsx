import { useCallback, useEffect, useState } from 'react'

import { applyRevert, fetchRevertAnchors, planRevert, type RevertAnchor, type RevertAnchors, type RevertPlan } from '../../rewindApi.ts'

/**
 * 右栏「回退」面板（P1-73 Web 侧 Rewind，`spec/workspace-rewind.md`）：
 * 列出可回退的回合边界（只读）→ 选中先看**只读计划**（文件侧会怎样）→ 确认才真回退。
 *
 * 真回退**产出新会话文件**（源会话一字节不动），成功后由外层切到新会话。
 */
export function RewindPanel({ session, onReverted }: {
  readonly session: string | null
  readonly onReverted?: (logFile: string) => void
}) {
  const [锚点, set锚点] = useState<RevertAnchors | null>(null)
  const [选中, set选中] = useState<number | null>(null)
  const [计划, set计划] = useState<RevertPlan | null>(null)
  const [错误, set错误] = useState<string | null>(null)
  const [忙, set忙] = useState(false)
  const [结果, set结果] = useState<string | null>(null)

  const 载入 = useCallback(async (): Promise<void> => {
    if (session === null) {
      set锚点(null)
      return
    }
    try {
      set锚点(await fetchRevertAnchors(session))
      set错误(null)
    } catch (cause) {
      set错误(cause instanceof Error ? cause.message : String(cause))
    }
  }, [session])

  useEffect(() => {
    set选中(null)
    set计划(null)
    set结果(null)
    void 载入()
  }, [载入])

  const 看计划 = async (anchor: RevertAnchor): Promise<void> => {
    if (session === null || 忙) return
    set忙(true)
    set错误(null)
    set结果(null)
    try {
      set选中(anchor.toSeq)
      set计划((await planRevert(session, anchor.toSeq)).plan)
    } catch (cause) {
      set错误(cause instanceof Error ? cause.message : String(cause))
    } finally {
      set忙(false)
    }
  }

  const 真回退 = async (): Promise<void> => {
    if (session === null || 计划 === null || 忙) return
    set忙(true)
    set错误(null)
    try {
      const r = await applyRevert(session, 计划.toSeq)
      set结果(`已回退到 seq ${String(r.toSeq)}，新会话：${r.logFile}${r.fileRestore !== undefined ? `（文件回到快照 ${r.fileRestore.checkpoint.slice(0, 8)}）` : r.fileRestoreSkipped !== undefined ? `（文件未动：${r.fileRestoreSkipped}）` : ''}`)
      onReverted?.(r.logFile)
      set计划(null)
      set选中(null)
    } catch (cause) {
      set错误(cause instanceof Error ? cause.message : String(cause))
    } finally {
      set忙(false)
    }
  }

  if (session === null) {
    return (
      <div className="dock-body rw">
        <div className="rw-empty">先打开一个会话：回退以会话为锚点（源会话只读，回退产出新会话）。</div>
      </div>
    )
  }

  return (
    <div className="dock-body rw">
      <div className="rw-head">
        <b>回退（Rewind）</b>
        <span className="rw-sub">文件 + 对话一起回到某条消息那一刻；源会话不动</span>
      </div>
      {错误 === null ? null : <div className="rw-error">{错误}</div>}
      {结果 === null ? null : <div className="rw-ok">{结果}</div>}
      {锚点 === null ? <div className="rw-empty">读取锚点…</div> : (
        <>
          <div className="rw-meta">可回退锚点 {锚点.plans.length} 个 · 会话共 {锚点.total} 条回合消息</div>
          {锚点.plans.length === 0 ? <div className="rw-empty">没有可回退的锚点（回合中间不能回退；先完成一轮）。</div> : null}
          <div className="rw-list">
            {锚点.plans.map((anchor) => (
              <div key={anchor.toSeq} className={选中 === anchor.toSeq ? 'rw-row on' : 'rw-row'}>
                <button className="rw-main" disabled={忙} onClick={() => { void 看计划(anchor) }}>
                  <span className="rw-seq">seq {anchor.toSeq}</span>
                  <span className="rw-detail">{anchor.detail}</span>
                  {anchor.checkpoint === undefined ? null : <span className="rw-tag">快照 {anchor.checkpoint.hash.slice(0, 8)}</span>}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {计划 === null ? null : (
        <div className="rw-plan">
          <div className="rw-plan-title">回退到 seq {计划.toSeq}：{计划.status}</div>
          <div className="rw-detail">{计划.detail}</div>
          {计划.status !== 'boundary' ? <div className="rw-error">这个位置不能当锚点，换一个 seq。</div> : (
            <div className="rw-actions">
              <button className="btn" disabled={忙} onClick={() => { void 真回退() }}>{忙 ? '回退中…' : '确认回退（产出新会话）'}</button>
              <button className="btn" disabled={忙} onClick={() => { set计划(null); set选中(null) }}>取消</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
