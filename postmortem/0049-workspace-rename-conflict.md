# 0049 — 并发 workspace rename 同名返回 500

> 冻结于 2026-12-08。GitHub #129 用真实 HTTP 并发复现：两个已登记工作区同时改成同名，
> 一条 200、一条 500 `internal`。体例见 `spec/postmortem.md`。

## Executive summary

路由先在请求内存快照上做重名预检查，两个请求都能通过；锁内第二次 `WorkspaceLog.rename` 由 fold
正确拒绝，但异常没有映射成 conflict，冒到统一兜底成了 500。生产修复已在 `fd52617c`：写路由进程内
串行，失败统一走 `并发写错误` 重读注册表并映射 409；本次补 #129 原样并发同名 rename ×5 的专项回归。

## Impact

- 影响面：`POST /workspaces/rename` 的并发重名竞争。
- 严重度：中高。冲突被报成服务端 bug，客户端不知道这是可纠正的重名，也不会展示“换个名字”。
- 未波及：串行重名（已有 409）、空名 400、不存在 id 404、注册表一致性。

## Timeline

- 2026-12-07：GitHub #129 报告并发同名 rename 一条 500。 [证据: file packages/server/test/workspace-lifecycle.test.ts:406]
- 2026-12-08：生产修复 `fd52617c` 收口工作区写路由与冲突映射。 [证据: file packages/server/src/workspace-routes.ts:116]
- 2026-12-08：补 #129 原样并发同名 rename ×5 专项判据。 [证据: file packages/server/test/workspace-lifecycle.test.ts:406]

## Root cause

**共因：内存预检查与锁内裁决之间的 TOCTOU。** 外层重名检查只是“为了让状态码说真话”的提示，
真正裁决在 fold；并发时 fold 拒绝的异常类型没有被端点翻译成 HTTP 冲突。正确做法是写失败后重读
最新状态，把“title 被占用”映射成 409 conflict，而不是让内部异常穿透。

为什么此前没抓到：已有并发测试覆盖 rename+unregister、自动登记+rename，但没有“两个已登记项
同时改成同一新名”这一最小场景。

## Guardrails added

- 工作区写路由进程内串行，避免请求快照交错。
- `并发写错误` 重读注册表：目标消失 404、title 占用 409 conflict、锁错误分类、未知才 500。
- 判据：#129 原样 5 轮，一个 200、一个 409 conflict、绝无 500，注册表恰一项占新名。
- TODO `U-72` 与本文留档。

## Lessons

1. **预检查只负责友好提示，裁决要在锁内**：两者之间必然有窗口。
2. **领域拒绝要映射成领域状态码**：fold 正确不等于 API 正确。
3. **并发异常也要重读事实**：只知道“失败了”分不清 404/409/500。
4. **最小竞争场景要直接覆盖**：相邻的并发测试不能替代同一资源上的同名竞争。
