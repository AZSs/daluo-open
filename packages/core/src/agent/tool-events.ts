/**
 * 工具事件的**归属**（刀73）：同一批 `onToolCall` 里混着主代理 / 子代理 / 验证者 / 成员 / 工作流节点。
 *
 * `id` 是**子会话 id**（子代理 `sub-<uuid>` / `workflowId/nodeId` / 成员名）；`label` 是给人看的一小段
 * （角色名优先，否则派活的那句话）——UI 只印 `label`，`id` 留给排障与日志对照。
 * `parentCallId` = **哪一次工具调用**派的它（来自 `AskOrigin.parentToolCallId`）：壳据此把子执行体的
 * 活动行挂回父卡、并在父调用收尾时撤掉（2026-11-25 的 TUI 活动面板）。
 */
export interface ToolEventAgent {
  kind: 'subagent' | 'workflow-node' | 'teammate' | 'verify'
  id: string
  label?: string
  parentCallId?: string
}
