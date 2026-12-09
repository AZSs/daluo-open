# 0032 — 并发工作区写交错：注销当前根 / rename+unregister 500

> 冻结于 2026-12-08。GitHub #146 首先报告两条并发 `POST /workspaces/unregister` 一 200 一 500；
> 后续对抗复审又稳定复现 `select + unregister` 注销当前根、`rename + unregister` 仍 500。体例见 `spec/postmortem.md`。

## Executive summary

unregister 路由先读注册表快照判 entry 与当前根，再调 `WorkspaceLog.unregister()`；后者会在锁内追平最新
状态并正确拒绝过期操作，但路由只把“并发已注销”映射成 404。更深的交错是：select 与 unregister 没有共享
串行边界，unregister 的当前根判断可被 select 的 `switchRoot` 穿过，导致当前根被注销；rename 也直接调用
`log.rename`，并发注销后异常直达 500。修复是让四条写路由进程内串行，并统一映射 rename/unregister 的
并发消失（404）与锁超时（409）。

## Impact

- 影响面：同一进程内并发的工作区切换、改名、注销操作；多标签页/脚本并发时可直接触发。
- 严重度：高。可能注销当前根、返回 500，或让界面状态与注册表不一致。
- 未波及：串行单请求、未知 id 404、重名 rename 409、越界路径 400；既有判据保持绿。

## Timeline

- 2026-12-07：GitHub #146 报告并发 unregister 一 200 一 500。 [证据: file packages/server/test/workspace-lifecycle.test.ts:280]
- 同日：unregister 增加“失败后重读最新注册表，已消失 ⇒ 404”，并发注销判据转绿。 [证据: file packages/server/src/workspace-routes.ts:414]
- 2026-12-08：复审复现并发 select+unregister 注销当前根、rename+unregister 500。 [证据: file packages/server/test/workspace-lifecycle.test.ts:290]
- 同日：四条写路由共享串行队列；rename/unregister 统一走“重读 404 / 锁超时 409”。 [证据: file packages/server/src/workspace-routes.ts:112]
- 同日：补当前根 409、select/rename 交错、锁占用 409 判据；workspace 面 57/57。 [证据: file packages/server/test/workspace-lifecycle.test.ts:315]

## Root cause

**共因：多步写操作没有共享同一个临界区。** 注册表自己的 append 锁只保护单次日志写入，不保护
“读当前根 → 判断 → 注销”整段；切换根改的是进程内 `let`，更不在注册表锁里。于是两个 HTTP handler 各自
持快照交错，产生注销当前根与 500。rename 的异常映射也没有覆盖并发消失这一类正常冲突。

为什么此前没抓到：unregister 判据都是串行；唯一并发用例只覆盖“重复注销同一 id”，没有覆盖与切根/改名交错。

## Guardrails added

- 按注册表文件的**可重入全局写链**覆盖四条写路由，以及 `GET /workspaces`/`GET /sessions` 的自动登记；
  自动登记不能再插进 rename 的「预判重名 → 写入」之间。
- rename/unregister 失败统一重读最新注册表：id 已不在活跃表 ⇒ 404 not-found；目标标题已被占用 ⇒ 409 conflict；
  锁超时等已知冲突 ⇒ 409 busy；其它错误继续上抛（不把真 bug 吞成 404 或 409）。
- 判据：并发注销 `[200,404]`；当前根 409；并发 select+unregister 当前根仍登记；并发 rename+unregister
  不 500（rename 200 或 404）；自动登记与 rename 并发只许 200/409；手动持锁时 unregister 409 busy 且条目不动。
- `spec/workspace.md` 注销口径补「并发已注销也 404」；TODO `U-55` 与本文留档。

## Lessons

1. **多步路由写操作需要共享临界区**：底层日志锁只保护 append，不保护业务判断。
2. **当前根是进程内状态**：注册表写与 `switchRoot` 必须串行，否则“当前根不可注销”只是检查时刻的真相。
3. **并发消失是可预期终态**：重复注销/改名目标被注销应映射 404，不能变成 500。
4. **错误映射要区分“离开”和“写失败”**：重读确认条目确实不在了才 404；锁超时仍是 409 busy。
