# 0058 — 并发 /chat 绕过运行并发上限

> 冻结于 2026-12-08。GitHub #120 用真实服务、两个同时 `POST /chat` 与延迟 mock LLM 复现：
> `DALUO_SERVE_MAX_CONCURRENT_RUNS=1` 下两条都 200，并各建会话。

## Executive summary

并发闸先读 `runs.list({status:'running'}).length`，真正登记在后续 `runs.start`；两个请求都能在登记前
看到空位。修复是新增同步 `createRunAdmission`：真实 running + 本闸 reserved 在同一临界区判定并占位；
`/chat` 读 body 前 acquire，`runs.start` 后释放预留位，所有早退/异常 finally 释放。

## Impact

- 影响面：所有 `POST /chat` 并发突发；对外模式的运营上限失效。
- 严重度：高。CPU/内存/子进程/上游模型用量可超过配置，且 429 语义失真。
- 未波及：单请求准入、`0` 不限模式、完成/取消后槽位释放、`/runs` 计数。

## Timeline

- 2026-12-07：GitHub #120 报告上限 1 下两条同时请求都 200。 [证据: file packages/server/test/concurrency-gate.test.ts:76]
- 2026-12-08：定位闸的检查在读 body 前、登记在 runs.start，二者非原子。 [证据: file packages/server/src/chat-routes.ts:248]
- 2026-12-08：新增 createRunAdmission 同步预留；chat 路由 acquire/release。 [证据: file packages/server/src/concurrency.ts:64]
- 2026-12-08：同时到达/400 释放判据转绿；server 697/697。 [证据: file packages/server/test/concurrency-gate.test.ts:76]

## Root cause

**共因：把「读计数」当成「占名额」。** 计数与登记之间隔着读 body 和大量异步装配；并发请求都能通过
同一个旧读数。正确边界是：准入判定与占位必须是同一个同步动作，占位后再做后续异步工作。

为什么此前没抓到：AC-1/AC-5 都是先发一条、等它成为 running 再发第二条；从未让两个请求同时穿过闸。
旧 spec 还把“瞬时超限”写成已知非目标，掩盖了这是配置上限失效。

## Guardrails added

- `createRunAdmission(activeRuns,max)`：running + reserved 同步判定/占位，release 幂等。
- `/chat` 读 body 前 acquire；`runs.start` 后立刻释放预留，真实 run 计数接管。
- 所有 early return/throw 经 finally 释放预留；`max=0` 仍不限。
- 判据：同时到达一 200 一 429、running≤1、被拒不建会话；400 早退释放槽；纯函数占位/释放。
- `spec/web-concurrency.md` 同步；TODO `U-81` 与本文留档。

## Lessons

1. **配额检查必须与配额占位同一临界区**：只读计数无法防止并发穿透。
2. **预留要覆盖异步准备期**：读 body/装配都在占位之后。
3. **交接要无缝**：真实 run 登记后立即释放 reserved，避免双计。
4. **所有早退路径都要释放**：否则坏请求会永久吃掉槽位。
