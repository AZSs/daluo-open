# 0033 — 并发 forget 双写 invalidate

> 冻结于 2026-12-08。GitHub #145 用两个独立进程 + 人为持锁稳定复现：同一 key 出现两条
> `memory/invalidate`，两个 forget 都成功。体例见 `spec/postmortem.md`。

## Executive summary

`MemoryLog.forget()` 在进入跨进程锁之前校验“key 存在 / 人格归属 / 当前有效 / 取代目标存在”。
两个写者可以都通过这段检查，然后依次拿锁。锁内只 `追平盘上()` 来按磁盘末条算 seq，却没有用刷新后的
投影重复业务校验；后到者于是把同一 key 再封口一次。修复是把四项校验抽成闭包，锁内追平后强制复验。

## Impact

- 影响面：多进程/多实例共用同一份 `memory.jsonl` 时的并发 forget；同一进程同实例由 chain 串行，不会撞。
- 严重度：高。重复 invalidate 破坏“一次成功封口”的审计事实，也让两个调用方都收到成功。
- 未波及：并发 remember（锁内已有人格/seq 处理）、recall、单进程重复 forget（锁外仍拒）。

## Timeline

- 2026-12-07：GitHub #145 报告两进程并发 forget 后日志出现两条 invalidate。 [证据: file packages/memory/test/memory.test.ts:358]
- 同日：定位到四类校验全在 `带记忆锁` 外，锁内只追平算 seq。 [证据: file packages/memory/src/memory.ts:646]
- 2026-12-08：新增双实例 + 手动锁屏障红测；锁内追平后复验四类前提。 [证据: file packages/memory/src/memory.ts:682]
- 同日：memory 全套 213/213 通过，spec 并发边界同步。 [证据: file spec/a4-memory.md:55]

## Root cause

**共因：跨进程锁只被当成 seq 互斥，没有当成业务前提的临界区。** 锁外校验是性能优化，不是正确性边界；
拿到锁后必须以最新磁盘投影重新确认“这次失效仍然合法”。否则两个写者都基于过期判断追加事件。
人格隔离与取代链完整性同样必须在锁内复验，不能只防重复 invalidate。

为什么此前没抓到：既有重复 forget 判据是串行第二次调用；并发判据只覆盖 remember，没有覆盖
“两个实例都通过锁外检查、再依次拿锁”的形状。

## Guardrails added

- `校验可失效` 闭包集中四类校验：key 存在、人格隔离、`isCurrentFact`、`supersededBy` 完整（含自指）。
- 锁外追平后调用一次（快速失败）；锁内追平磁盘后**再调用一次**（正确性边界）。
- 判据：双实例 + 手动锁屏障并发 forget ⇒ 仅一个 fulfilled，另一个报“已失效”，日志只有一条 invalidate。
- `spec/a4-memory.md` 并发边界补“锁内复验”；TODO `U-56` 与本文留档。

## Lessons

1. **文件锁保护的是临界区里的全部前提**，不只是 seq/append。
2. **锁外校验只能算快速失败**：正确性必须在锁内用最新状态重做。
3. **人格隔离与取代链完整性也要在锁内复验**，不能只盯着“重复失效”一个症状。
4. **并发测试要构造“都通过锁外检查”的确定性屏障**，否则顺序执行永远绿。
