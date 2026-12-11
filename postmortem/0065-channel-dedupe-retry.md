# 0065 — channel 处理失败仍被去重吞掉

> 冻结于 2026-12-11。GitHub #112：同一 messageId 首次 run 抛错后重投返回 duplicate，消息永久无回复。

## Executive summary

`ChannelRouter.dispatch()` 在任何处理开始前就调用 `DedupeWindow.seen()` 永久登记。绑定读/写、run、
adapter.send 任一失败都不会撤销登记，平台按 at-least-once 正常重投会被静默吞掉。
修复是新增 `DedupeWindow.forget()`，dispatch 仅成功后保留登记，失败先撤销再抛错；对“run 已成功、仅回复发送失败”
缓存已生成回复，重投只重发，绝不重跑 run。

## Impact

- 影响面：模型服务暂时不可用、存储抖动、回复投递失败时的平台重投。
- 严重度：高（用户消息永久丢失回复）。
- 未波及：成功去重、在飞去重、无 messageId 的不去重语义、同会话串行。

## Timeline

- 2026-12-10：GitHub #112 报告首次 transient 失败后重投 duplicate。 [证据: file packages/channel/test/channel.test.ts:200]
- 2026-12-11：定位 dispatch 开始即永久 seen。 [证据: file packages/channel/src/index.ts:193]
- 2026-12-11：新增 forget 并在 dispatch 失败路径撤销。 [证据: file packages/channel/src/index.ts:214]
- 2026-12-11：三失败后重投成功/再 duplicate 判据转绿；channel 7/7。 [证据: file packages/channel/test/channel.test.ts:200]

## Root cause

**共因：把“收到”当成“处理成功”。** 去重窗口的语义应是“已成功处理过”，但实现只记录“第一次见”。
平台投递是 at-least-once，失败必须允许重试，否则一次瞬时故障就变成永久丢弃。

为什么此前没抓到：既有判据只测成功路径的重复投递与在飞去重，没有让 run/adapter.send/binding 失败。

## Guardrails added

- `DedupeWindow.forget(id)`：撤销登记并从淘汰顺序移除，无 id/未登记是 no-op。
- `dispatch` 成功才保留登记；绑定写、run、adapter.send 等任一失败先 forget 再抛原错误。
- 在飞重复仍立即 duplicate；无 id 仍不去重。
- send 失败缓存已生成回复（上限 1000，超限最旧项淘汰后回退重跑），重投只重发；成功后清除缓存。
- 空串 messageId 与 undefined 同口径：不进出重发缓存，避免下一条无 id 消息串到旧回复。
  - 判据覆盖绑定写失败、run 失败、回复发送失败三条路径；send 重试断言 run/绑定不重跑，再下一次才 duplicate。
  - DedupeWindow.forget 同步删除 Set 与淘汰顺序，补容量/重登记判据。
- `spec/channel.md` 同步；TODO `U-88` 与本文留档。

## Lessons

1. **去重记录的是成功处理事实，不是收到事实**。
2. **失败必须回滚所有准入登记**，否则重试永远进不来。
3. **在飞与已成功要区分于“未完成”**：失败后应回到未完成。
4. **测试要打每一个失败步骤**，只测 run 会漏绑定/发送。
