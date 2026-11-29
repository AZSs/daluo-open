# W-02 批次一（①⑤⑥）对抗审查记录

- 日期：2026-11-29
- 被审提交：`4575459a`（worktree `/tmp/daluo-adv-batch1`，detached HEAD）
- 审查者：claude-code 子代理（`adv-batch1`）
- **执行受限**：该会话为 `dontAsk` 权限模式，`npx` / `vitest` / 写探针全部被拒，故为**静态推演 + 行号取证**；
  需要运行时定论的点在报告末尾「未能证伪的假设」如实标注。主代理对 N2（zod 4.6.7 record 丢
  `__proto__` 键）与真实子 run 首事件（`session/created`，sessionId = 入参）做了本地复验。

## 结论

**放行（是）**：①⑤⑥ 的核心逻辑对症——结果表/依赖表全部改到「自有属性」判据；tools 三态在落
`workflow/start` 前 loud；证据改读 `RunOutput.logFile` 且零事件判 failed，`restore` 抛错降级为节点
failed 不崩编排。未发现已证实的阻塞项。

## 非阻塞发现与处置

| # | 发现 | 处置 |
|---|---|---|
| N1 | `define` 完全绕过 ⑤ 的 tools 契约：`tools: []` 能注册成功、`" read_file "` 带空白存进注册表 ⇒ 内联能跑、注册后跑不了 | **已修**：`RegisteredNodeSchema.tools` 加 `trim().min(1)` + 数组 `min(1)`；补 3 条判据（define 空数组 error / trim 落盘 / 按名跑真的传 trim 后的工具） |
| N2 | 注册表 `dependsOn` 的 `__proto__` 键被 zod 4.6.7 `z.record` **静默跳过**（实测解析后只剩 `b`）⇒ define 成功但依赖边消失 | **已修**：define 前对原始 `dependsOn` 做 `Object.hasOwn('__proto__')` 拒绝；读侧 parse 前同判据 fail loud（手写/旧日志也不静默丢边）；补 2 条判据 |
| N4 | 证据只数事件、不校验 `sessionId`：撞名时子 run 在前一个 node 的会话里续跑（`ensureSession` 返回历史 sessionId），证据门会「更绿」 | **已修**：`inspectNodeEvidence` 增 `expectedSessionId` → `sessionMismatch`；`nodeDeliveryVerdict` 先判归属；workflow 工具传 `subagentId`。补单测 + 工具级判据 |
| N5 | `RunOutput.logFile` 为空串/undefined 时理由不点名路径；undefined 会先在 `EventLog.restore` 炸成 TypeError | **已修**：空串/非字符串退回工具自拼路径（读不到仍 failed 且点名路径）；补判据 |
| N6 | 夹具只写 `message/user`（真实子 run 首条必是 `session/created`）；⑤ 只断言 `subagent/start` 未落、没断言 `workflow/start`；注册表路径的 tools 无判据；corrupt 用例没有下游 skipped 组合 | **已修**：夹具补 `session/created`；⑤ 断言「不落任何编排事件」；注册表 tools 3 条；corrupt 用例补下游 skipped |
| N3 | 真实子 run 至少落 `session/created`，`eventCount===0` 主要命中「日志指向空/别处」；只落会话骨架（`unknownOutcomeGate` 提前返回）仍按只读 completed；工具不看 `result.stopReason` | **记为已知边界**：本门判据是「交付证据」，不把「没干活」单独定罪；要治需引入 stopReason 分档（另片） |
| N7 | `renderResults` 按完成时序插入 ⇒ 回显顺序抖动（`workflow/end` 已排序） | **已修**（归 ③ 的确定性片）：`renderResults` 按 id 排序；补判据 |

## 未能证伪的假设（审查者自列）

1. 57/57 全绿、typecheck 0 错：权限拒绝，未能复验。
2. `Object.create(null)` 的 dependsOn 能通过 `workflow/start` zod 落盘：静态推演应通过，未运行时验证。
3. `hasOwnProperty` / `valueOf` / `isPrototypeOf` 等 id 全组合：靠同一套 Set/Map/`Object.hasOwn` 推演，未逐一实跑。
4. `tools` 为 `null`/字符串/对象：走「非数组 ⇒ error」分支，未实跑。
5. 数值键 / 空字符串键：推演安全，未实跑。
6. `EventLog.restore` 对目录/权限不可读文件的抛错：推演被 catch 兜成节点 failed，未实跑。
7. ④ 撞名导致「静默并会话」：属 ④ 的账，本批不修；N4 的归属校验让它在证据门响亮失败。
