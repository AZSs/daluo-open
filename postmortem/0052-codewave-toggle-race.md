# 0052 — codewave-gateway 并发 toggle 后 stop 仍运行

> 冻结于 2026-12-08。GitHub #126 用真实 Cordis 插件、设置行与代理子进程复现：
> `set(true)` 与 `set(false)` 都 fulfilled，但 `/healthz` 仍 200。体例见 `spec/postmortem.md`。

## Executive summary

`codewave-gateway` 的 `start()` / `stop()` 各自维护 `starting` / `stopping`，没有共享操作队列或代次。
start 在等健康期间，stop 可以先清空 child 返回；start 随后仍把状态标成 running 或重新拉起进程。
修复是让 start/stop 共用一条操作队列，调用时立即记录 `enabled` 最后意图，并在 start 的每个异步阶段
复查；被 stop 覆盖时自行收掉刚拉起的子进程。

## Impact

- 影响面：设置页并发 toggle、快速开关、卸载/启动交错。
- 严重度：高。用户明确关闭后本地代理仍在监听，设置行与实际状态不一致。
- 未波及：串行起停、provider 写入、端口复用、disposer 单次收口。

## Timeline

- 2026-12-07：GitHub #126 报告并发 toggle 后代理仍健康。 [证据: file packages/plugin-codewave-gateway/test/plugin.test.ts:167]
- 2026-12-08：定位 start/stop 无共享队列，starting 与 stopping 各自为政。 [证据: file packages/plugin-codewave-gateway/src/index.ts:190]
- 2026-12-08：加串行操作队列 + enabled 最后意图 + 每阶段复查。 [证据: file packages/plugin-codewave-gateway/src/index.ts:238]
- 2026-12-08：true+false / false+true 真子进程判据转绿；codewave 40/40。 [证据: file packages/plugin-codewave-gateway/test/plugin.test.ts:167]

## Root cause

**共因：起停没有单一顺序与最后意图。** start 和 stop 都是可重入的异步流程，共享 child/state 却没有
串行化；stop 只能看到当前已发布的 child，看不到 start 局部尚未赋值的 spawn/等待。正确边界是：
调用时记录意图，操作按调用顺序串行执行；每个异步阶段结束都复查意图，过期流程自行清理。

为什么此前没抓到：既有 toggle 判据是串行 set(false) 再 set(true)，不会让两个操作在等健康窗口交错；
也没有把“最后一次意图”作为最终状态断言。

## Guardrails added

- start/stop 共用一条串行队列，队列失败不毒化后续。
- `enabled` 在调用时立即更新，代表最后意图。
- start 在 probe、spawn 前、waitReady 后复查；被覆盖时 TERM/KILL 自己的子进程。
- 判据：true+false 必停、false+true 必起，等待 `/healthz` 与设置行一起核对。
- README 同步；TODO `U-75` 与本文留档。

## Lessons

1. **可重入异步生命周期必须串行化**：starting/stopping 两个布尔挡不住交错。
2. **“最后意图”要单独记录**：只靠 Promise 返回值会看到中间状态。
3. **过期启动要自清理**：stop 看不到局部子进程，start 自己必须收。
4. **并发判据要核对最终外部状态**：healthz + 设置行，而不是只看 Promise fulfilled。
