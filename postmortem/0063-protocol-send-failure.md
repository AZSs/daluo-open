# 0063 — protocol stream send 失败泄漏在飞请求

> 冻结于 2026-12-11。GitHub #110：`FramedClient.stream()` 在 `在飞.set(id, …)` 后 `await t.send()`；
> 传输层 send reject 时异常冒泡，但在飞项与块队列没有收尾。

## Executive summary

`stream()` 只处理了对端 `fail/end` 的收尾，没有处理**本端发送失败**。send reject 后请求仍留在在飞表，
块队列永不结束；迟到响应会命中残留回调，反复失败会积累请求级资源。
修复是捕获待办对象，send 失败仅删同一项并以同错误终止头部/块队列，再抛给调用方。

## Impact

- 影响面：网络抖动、连接关闭竞态、载体拒绝写入时的长驻 server/desktop 进程。
- 严重度：中高（资源泄漏 + 迟到响应串入旧回调）。
- 未波及：成功路径、对端 fail/end、cancel、握手致命路径。

## Timeline

- 2026-12-10：GitHub #110 报告 send reject 后请求未清理。 [证据: file packages/protocol/test/client.test.ts:118]
- 2026-12-11：定位 `在飞.set` 后 await send 缺失败回滚。 [证据: file packages/protocol/src/client.ts:284]
- 2026-12-11：加入同项删除 + 同一错误中止头部/队列。 [证据: file packages/protocol/src/client.ts:288]
- 2026-12-11：失败/迟到/后续请求判据转绿；protocol 41/41。 [证据: file packages/protocol/test/client.test.ts:118]

## Root cause

**共因：只画了成功路径与“对端错误”路径，漏了“本端发送失败”这条边。** 在飞表项的生命周期由
response `end/fail` 或 cancel 结束；send reject 是一条新的终止边，没有对应出口。

为什么此前没抓到：测试桩的 send 永远成功；只验证流式成功、对端 fail、cancel，没有让 carry send reject。

## Guardrails added

- send 失败仅删除仍是同一个待办对象的表项。
- 同一错误同时 reject 头部 Promise、结束块队列，并抛给调用方。
- 可选 `pendingCount?()` 诊断口，让在飞泄漏可机验。
- 判据：失败后归零；迟到 response_start/chunk/end 不触发；后续请求成功；
  并发双请求中一条 send 失败时另一条仍在飞并最终成功（钉住只删同一项）。
- `spec/framed-transport-history.md` 留档；TODO `U-86` 与本文留档。

## Lessons

1. **每个资源登记点都要有所有失败边的出口**。
2. **同一错误要贯穿头部与块队列**，否则调用方看到两种失败。
3. **迟到帧必须靠“表项已删”机械忽略**，不能靠对端不发。
4. **泄漏需要可观测**：诊断口让“资源是否回落”能被断言。
