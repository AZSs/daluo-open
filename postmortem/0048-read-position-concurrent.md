# 0048 — 并发 /read-position 更新静默丢失读位

> 冻结于 2026-12-08。GitHub #130 用真实 HTTP 并发复现：a/b 两会话读位更新都 200，
> 最终文件只剩一个。体例见 `spec/postmortem.md`。

## Executive summary

`/read-position` 每个请求各自读取整份读位表、在内存中合并自己那条、原子替换整文件。
原子写不防并发请求从同一旧快照出发互相覆盖。生产修复已在 `3620047d`：读位写动作在
`withFileLock` 内完成读取 → 合并 → 原子写；本次补 #130 原样两会话并发 ×5 的专项回归。

## Impact

- 影响面：所有并发写用户级读位的入口（Web `/read-position`、恢复/前端可能触发多次）。
- 严重度：高。API 都报成功，但其他会话的读位静默丢失，用户回来时阅读位置回退。
- 未波及：单会话更新、读位校验、原子写完整性。

## Timeline

- 2026-12-07：GitHub #130 报告 a/b 并发读位只剩一个。 [证据: file packages/server/test/side-file-concurrency.test.ts:209]
- 2026-12-08：生产修复 `3620047d` 将读位写动作收进 `withFileLock`。 [证据: file packages/server/src/session-routes.ts:90]
- 2026-12-08：补 #130 原样两会话 ×5 专项判据。 [证据: file packages/server/test/side-file-concurrency.test.ts:209]

## Root cause

**共因：原子替换不构成事务。** 读位文件是整表快照，但并发请求的“读→合并→写”没有互斥；
后一次 rename 会覆盖前一次刚加入的另一个会话。正确边界是把读表→合并→写表整段放进文件锁。

为什么此前没抓到：既有读位判据串行更新；原并发测试只保证“成功”和单次六会话，没有逐轮清空文件的
最小复现，上一轮残留可能掩盖下一轮丢更新。

## Guardrails added

- 读位写动作统一在 `withFileLock(读位文件)` 内执行。
- 判据：六会话并发更新全部保留。
- #130 原样最小场景 ×5：每轮清空文件后并发 a/b，两个读位必须都在。
- TODO `U-71` 与本文留档。

## Lessons

1. **整表 JSON 的并发更新必须加锁**：原子写只保证完整，不保证合并。
2. **读位键要全量核对**：只看响应 200 或只查一个会话会漏掉覆盖。
3. **最小复现每轮清空**：否则上一轮已有键会制造假绿。
4. **同源侧文件共用一套锁纪律**：settings/reminders/read-position 都不许在锁外读改写。
