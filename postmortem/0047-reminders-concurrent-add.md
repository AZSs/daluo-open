# 0047 — 并发 /reminders 新增静默覆盖

> 冻结于 2026-12-08。GitHub #131 用真实 HTTP 并发复现：a/b 两条新增都 200，最终只剩 a。
> 体例见 `spec/postmortem.md`。

## Executive summary

`/reminders` 每个写请求各自读取整份提醒表、在内存中修改、原子替换整文件。原子写不防两个请求
从同一旧快照出发互相覆盖。生产修复已在 `3620047d`：提醒的写动作统一在 `withFileLock` 内完成
读整表 → 改 → 原子写；本次补 #131 原样两 id 并发 ×5 的专项回归。

## Impact

- 影响面：所有并发写 reminders 的入口（Web `/reminders` POST/DELETE/ack）。
- 严重度：高。两个新增都报成功，但一条提醒静默消失，用户不会收到。
- 未波及：单请求新增/删除/ack、过期判断、原子写完整性。

## Timeline

- 2026-12-07：GitHub #131 报告并发新增 a/b 只剩 a。 [证据: file packages/server/test/side-file-concurrency.test.ts:159]
- 2026-12-08：生产修复 `3620047d` 将所有提醒写点收进 `withFileLock` 读改写。 [证据: file packages/server/src/session-routes.ts:83]
- 2026-12-08：补 #131 原样两 id ×5 专项判据。 [证据: file packages/server/test/side-file-concurrency.test.ts:159]

## Root cause

**共因：原子写被当成并发事务。** `写提醒` 保证文件不半截，但不保证“读到的表”在写回前没被改过。
两个请求都从空表开始，后一个 rename 覆盖前一个。正确边界是把读表→改表→写表整段放进文件锁。

为什么此前没抓到：既有提醒判据是串行新增/删除/ack；原并发测试覆盖了六 id 和混跑，
但没有逐轮清空文件的最小复现，容易让“文件里恰好已有另一条”掩盖丢失。

## Guardrails added

- 提醒所有写动作共用 `改提醒`：`withFileLock` 内读表→改→原子写。
- 判据：六 id 并发新增全部保留；DELETE 与 ack 混跑互不覆盖。
- #131 原样最小场景 ×5：每轮清空 `reminders.json` 后并发 a/b，两条必须都在。
- TODO `U-70` 与本文留档。

## Lessons

1. **原子替换不等于读改写安全**：锁范围必须覆盖整个事务。
2. **写动作要共用一个锁入口**：POST/DELETE/ack 各自实现迟早漂。
3. **成功响应要配最终状态断言**：并发下“都 200”不能证明数据都在。
4. **最小复现每轮清空文件**：否则上一轮残留会掩盖下一轮丢更新。
