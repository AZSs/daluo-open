# 0027 — POPO 畸形事件消耗 messageId，合法重试被去重丢弃

> 冻结于 2026-12-08。GitHub #151 用真实 `PopoLongConnection` + WebSocket-like transport 稳定复现：
> 同 messageId 先投畸形 data、再投合法事件，事件回调 0 次。体例见 `spec/postmortem.md`。

## Executive summary

`handleMessage()` 在 timestamp 校验与事件解密之前就把 `messageId` 写进 `seen`。畸形或暂时解不开的首帧
会提前 return，但 ID 留在去重集合里；随后同一 ID 的合法 at-least-once 重推被误判为重复并静默丢弃。
修复是把“去重登记”挪到解码成功且未过期之后：入口只做已见短路，未成功处理的事件永不消费 ID。

## Impact

- 影响面：POPO 长连接的所有 ROBOT_EVENT；尤其是 AES key 暂时不一致、payload 短暂损坏、过期判断边界。
- 严重度：高。用户/平台重推是 at-least-once 的正常恢复路径；被去重吞掉意味着消息永久丢失且只留 debug 日志。
- 未波及：STOMP 帧解析、连接重连、跨进程实例锁；这些路径不变。

## Timeline

- 2026-12-07：GitHub #151 报告同 messageId 的畸形首帧后，合法重推回调 0 次。 [证据: file packages/plugin-popo-channel/test/long-connection.test.ts:152]
- 同日：定位到 `seen.set(id, true)` 位于 timestamp 校验与 `decodeEventPayload()` 之前。 [证据: file packages/plugin-popo-channel/src/long-connection.ts:343]
- 2026-12-08：新增红测；修复为“成功解码且未过期后才入集合”。 [证据: file packages/plugin-popo-channel/src/long-connection.ts:356]
- 同日：plugin-popo 全套 93/93 通过，spec 去重口径同步。 [证据: file spec/popo-channel.md:33]

## Root cause

**共因：把“收到过”当成“处理成功过”。** 去重集合应记录可重放的终态，而不是投递尝试；失败/畸形/过期的
首帧没有产生事件，必须保持可重试。当前代码在入口提前登记 ID，导致所有早退路径都污染去重集合。

为什么此前没抓到：既有去重判据只测“两个合法事件同 ID，第二个不回调”，没有测“第一个失败后第二个合法”。
这正是 at-least-once 投递最需要覆盖的恢复路径。

## Guardrails added

- 入口只做 `seen.has(id)` 快速短路，不再提前写集合。
- 过期或解密失败直接 return，不消费 ID；成功解码且未过期后才 `seen.set` 并触发 onEvent。
- onEvent 同步抛错 / 异步 reject 时 `seen.delete(id)`：处理失败也不算「成功处理」，允许平台重推。
- 处理中同 ID 重推挂 `inFlight` promise；首个失败后自动补跑，成功后不重入。
- 判据：畸形/过期首帧 + 同 ID 合法重推各 ⇒ 回调 1 次；onEvent 同步抛错或异步 reject 后同 ID 重试 ⇒ 成功；
  处理中重推在首个失败后自动补跑；成功后同 ID 再推 ⇒ 仍去重。plugin-popo 全套 93/93。
- `spec/popo-channel.md` 明确「仅成功解码且未过期后入集合」；TODO `U-50` 与本文留档。

## Lessons

1. **去重集合的语义是“已成功处理”，不是“解码成功过”**：畸形、过期、解密失败与 onEvent 失败都必须保留重试机会。
2. **所有 early return 都要问一句：它消费了什么资源？** 这里消费的是消息 ID，代价是永久丢消息。
3. **at-least-once 的测试必须覆盖“第一次坏、第二次好”**，只测两个好事件不能证明恢复路径。
