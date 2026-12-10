# 0054 — 跨 TeamService 实例绕过任务 CAS

> 冻结于 2026-12-08。GitHub #124 用真实 EventLog 与两个 TeamService 实例复现：同 revision 并发 claim
> 双 fulfilled，日志出现两个 revision 2，第二个被 fold 拒收。体例见 `spec/postmortem.md`。

## Executive summary

`TeamService.serialize()` 只串行单个实例的 `writeChain`。同一份 EventLog 上存在多个实例时，它们各自
可以在对方 append 前读取旧投影，CAS 校验因此失效；API 在事件已被投影拒绝后仍报告成功。
修复是把整个读改写段放入与 `EventLog.append` 共用的 `withLogLock(log.file, …)` 跨实例写闸，并删掉
实例 `writeChain`（两层锁会与已持锁调用互等）。随后进一步统一 `makeAnnotator`：它也改用同一把日志锁包住
`nextSeq+append`，消除 annotator 私有链与日志锁的反序死锁。

## Impact

- 影响面：同一日志上多 TeamService 实例的 task CAS、id 分配、成员/任务/消息额度。
- 严重度：高。冲突被谎报成功，日志出现被 fold 拒收的重复 revision，状态与回执不一致。
- 未波及：单实例串行、正常 append seq、台账/邮件/任务 happy path。

## Timeline

- 2026-12-07：GitHub #124 报告同 revision 并发 claim 双成功。 [证据: file packages/team/test/team-service-tasks.test.ts:14]
- 2026-12-08：定位实例级 writeChain 挡不住跨实例读旧投影。 [证据: file packages/team/src/service.ts:426]
- 2026-12-08：临界区接入 withLogLock；council 全超时，定位实例 writeChain 与外部日志锁互等。 [证据: file packages/team/src/service.ts:426]
- 2026-12-08：删实例 writeChain；annotator 改同一日志锁；team 351/351、相关 58/58。 [证据: file packages/core/src/session/annotator.ts:15]

## Root cause

**共因：事务边界画在实例上，而争用面在日志文件上。** `writeChain` 是进程内实例字段；同一日志被多个
实例持有后，两个 CAS 都读旧态。`EventLog` 已有按路径分键、可重入的写闸，但 TeamService 没用它。
第二层根因是锁顺序：TeamService 若同时保留实例 `writeChain` 与日志锁，外部已持日志锁再调本服务时，
会排到「正在等日志锁的实例任务」之后而互等。annotator 的私有 promise 链也会与日志锁按相反顺序获取，
外部 annotator 与 TeamService 并发时同样死锁。

为什么此前没抓到：既有并发判据都在同一个 TeamService 实例内；服务端常规路径也共享实例，
跨实例只在重开日志/多入口时出现。

## Guardrails added

- `serialize()` 只用 `withLogLock(log.file, fn)`，不再叠实例 writeChain。
- `makeAnnotator` 也用同一把日志锁包住 `nextSeq+append`，统一全仓写入锁顺序。
- 判据：两实例同 revision claim 一成一 STALE；第二实例连 append 都进不来；投影只有一个 revision 2。
- `agent-team-history.md` 留档；TODO `U-77` 与本文留档。

## Lessons

1. **锁的粒度要对齐争用面**：争用的是日志文件，不是 service 实例。
2. **重入标记必须带异步上下文**：实例布尔会把并发误判成重入。
3. **一把锁要有单一获取顺序**：实例链、annotator 链都不能与日志锁叠成反序。
4. **CAS 的成功必须等于事件被 fold 接受**：API 不能在 append 被投影拒绝后仍 fulfilled。
