# 0050 — POPO 回复投递失败被吞

> 冻结于 2026-12-08。GitHub #128 用真实桥类复现：`chat()` 成功、`sendText()` 抛平台错误，
> `handleEvent()` 仍 fulfilled，`lastError` 有值但调用方不知道失败。体例见 `spec/postmortem.md`。

## Executive summary

`PopoBridge.reply()` 捕获 `sendText()` 异常后只更新 `lastError`，不重新抛出；`handleEvent()` 的串行队列
`.catch` 又把处理错误吞成 resolved。两层叠加使“回复没送达”被上报为“消息处理成功”，平台 at-least-once
重投不会发生。修复是 `reply()` 记录后 rethrow；`process()` 只把 chat/state 错误转成失败提示，模型回复
投递失败直接上抛；`handleEvent()` 的队列 catch 仅用于保活，返回原始 rejection。

## Impact

- 影响面：POPO 普通问答、命令回执、审批应答、非文本回执的所有 sendText 失败。
- 严重度：高。用户没收到回复，平台却当作成功；没有重投、告警或补偿入口。
- 未波及：chat 本身失败时仍会尝试发失败提示；会话绑定、命令、队列串行、去重。

## Timeline

- 2026-12-07：GitHub #128 报告 sendText 抛错但 handleEvent fulfilled。 [证据: file packages/plugin-popo-channel/test/bridge.test.ts:404]
- 2026-12-08：定位 reply 吞错 + handleEvent 队列 catch 吞错双层。 [证据: file packages/plugin-popo-channel/src/bridge.ts:243]
- 2026-12-08：reply rethrow；投递失败从 process 上抛；队列用 settled 保活但返回 run rejection。 [证据: file packages/plugin-popo-channel/src/bridge.ts:406]
- 2026-12-08：一次性失败 + 下一条仍处理的判据转绿；POPO 112/112。 [证据: file packages/plugin-popo-channel/test/bridge.test.ts:404]

## Root cause

**共因：把“已尝试投递”当成“已送达”。** 发送异常被当成可记录的旁路信息，而不是本次消息处理的终态；
同时队列为了不中断后续消息，把错误也从返回值里抹掉了。正确边界：队列可以继续，但本次 `handleEvent()`
必须 reject，长连接才能释放 messageId 并等待平台重投。

为什么此前没抓到：既有失败判据只覆盖 chat 失败（还能发失败提示），没有覆盖 sendText 自身失败；
长连接层有 onEvent reject 测试，但桥从不 reject，两层各测各的。

## Guardrails added

- `reply()` 记录后 rethrow。
- chat/state 错误仍转成 `⚠️ 处理失败` 提示；模型回复投递失败直接上抛。
- `handleEvent()` 队列用 settled 链保活，但向调用方返回原始 rejection。
- 判据：模型回复 sendText 失败 ⇒ handleEvent reject、lastError、下一条消息仍能处理；
  ask 提示失败 ⇒ 回合 reject 且 lastError 不被清空；answer 回执失败 ⇒ reject 且 pending 保留；
  ask/answered 抢跑也不清待回执；重投答案只补回执、不再 POST /answer；
  /new 回执失败后重投不清新绑定；/stop 回执失败后重投不重复 interrupt；
  普通消息按平台 messageId 重投只补回复、不重跑模型；长连接把 messageId 真的透传到桥；
  answer 回执/409 期间出现新 ask B 只删 A、不误删 B；state.put 失败且失败提示也发不出时，
  重投只补提示、不重跑 chat；answer 409/stop 中断失败提示发送失败也按 messageId 只补提示；
  ask 的发送 promise 纳入回合结算（迟到 reject 也不漏）；发送失败的 ask 立即撤销 pending；
  answer 待补回执时新消息排队跑 chat 而不会被当答案；/new 不清 messageId 待补发缓存。
- `spec/popo-channel.md` 同步；TODO `U-73` 与本文留档。

## Lessons

1. **投递失败是处理失败**：记录错误不等于完成交付。
2. **队列保活与本次结果要分开**：内部 catch 不能改写给调用方的返回值。
3. **at-least-once 依赖 rejection**：messageId 只有在处理失败时才释放。
4. **两层各自绿不代表接线绿**：长连接 reject 测试与桥测试必须接起来看语义。
