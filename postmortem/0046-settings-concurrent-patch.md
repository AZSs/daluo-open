# 0046 — 并发 /settings 局部更新互相覆盖

> 冻结于 2026-12-08。GitHub #132 用真实 HTTP 并发复现：两个不同键的局部 patch 都返回 200，
> 最终文件只剩一个键。体例见 `spec/postmortem.md`。

## Executive summary

`/settings` 每个请求独立读取整份设置快照，改自己那一段后原子替换整个文件。原子写只防半截，
不防两个请求从同一旧快照出发互相覆盖。生产修复已在 `3620047d` 统一走 `updateSettings`：
在 `withFileLock(file)` 内 load → mutate → save，后一个 patch 基于前一个结果。本提交补 #132
原样两键并发 ×5 的专项回归。

## Impact

- 影响面：所有并发写用户级 settings 的入口（Web `/settings`、会话顺序等同源写者）。
- 严重度：高。两个请求都报成功，但用户偏好静默丢失，且下一次读取才暴露。
- 未波及：单请求更新、未知键保留、值归一化、原子写完整性。

## Timeline

- 2026-12-07：GitHub #132 报告 theme/fontSize 并发丢一键。 [证据: file packages/server/test/side-file-concurrency.test.ts:76]
- 2026-12-08：生产修复 `3620047d` 收口所有写点到 `updateSettings` 锁内事务。 [证据: file packages/core/src/settings/settings.ts:307]
- 2026-12-08：补 #132 原样最小场景 ×5（每轮删文件）专项判据。 [证据: file packages/server/test/side-file-concurrency.test.ts:76]

## Root cause

**共因：原子替换被误当成事务。** `saveSettings` 保证“整份 JSON 不半截”，但读与写之间没有互斥；
并发请求各自基于同一旧快照，最后 rename 的赢家覆盖其他键。正确边界是把 load→mutate→save 整段放进锁。

为什么此前没抓到：既有设置判据只测串行写入、未知键保留与白名单；没有真 HTTP 并发不同键；
单靠原子写测试也无法发现丢更新。

## Guardrails added

- 所有 settings 写点统一 `updateSettings`；`withFileLock` 内完成读改写。
- 判据：并发 POST 六个不同设置键全部保留；同源 `/sessions/order` 与 `/settings` 并发也不丢键。
- #132 原样最小场景 ×5：每轮清空文件后 theme + fontSize 并发，两个键必须都在。
- `spec/settings.md` 写明并发更新必须都保留；TODO `U-69` 与本文留档。

## Lessons

1. **原子写 ≠ 并发安全**：完整文件仍会被后写者覆盖。
2. **读改写事务必须持锁**：锁范围要覆盖 load 到 save。
3. **“都返回 200”不是成功证据**：并发更新要读最终文件核对所有键。
4. **最小复现要重复多轮**：单轮可能因调度恰好不重叠而假绿。
