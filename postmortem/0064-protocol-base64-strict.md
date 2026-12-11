# 0064 — protocol base64 宽松解码静默截断

> 冻结于 2026-12-11。GitHub #111：`fromBase64('%%%')` 返回空字节，`fromBase64('YQ!!')` 返回 `a`；
> `decodeMessage` 对 body/data 只检查字符串类型，坏编码被交给上层。

## Executive summary

Node 的 `Buffer.from(text,'base64')` 会忽略非法字符并接受不完整输入。协议层缺少结构校验，
且 decodeMessage 没有调用 fromBase64，导致传输损坏/代理篡改/恶意对端可静默改写二进制。
修复是结构正则 + 解码后重编码逐字一致，并在 request.body/chunk.data 入口调用同一校验。

## Impact

- 影响面：所有二进制请求体/响应块的解码路径。
- 严重度：高（数据被静默截断/改写，调用方无法区分协议错误）。
- 未波及：合法 base64、空载荷、帧分帧层。

## Timeline

- 2026-12-10：GitHub #111 报告宽松 base64 接受非法输入。 [证据: file packages/protocol/test/messages.test.ts:75]
- 2026-12-11：定位 `fromBase64` 直接 Buffer.from、decode 只查字符串。 [证据: file packages/protocol/src/messages.ts:94]
- 2026-12-11：加入结构正则 + 重编码一致性校验。 [证据: file packages/protocol/src/messages.ts:94]
- 2026-12-11：body/data 入口校验与边界判据转绿；protocol 43/43。 [证据: file packages/protocol/test/messages.test.ts:75]

## Root cause

**共因：把底层库的宽松解码当成协议校验。** Node 的 base64 解码器面向容错场景，而协议消息要求
坏编码 fail loud；两者目标相反。decodeMessage 又只检查字段类型，等于把“是不是 base64”留给消费方。

为什么此前没抓到：既有测试只验证合法往返与空载荷，没有非法字符/padding/长度/尾位集合。

## Guardrails added

- 结构正则：合法字母表、长度 4 倍数、padding 仅末尾 0–2 个。
- 解码后重编码逐字一致：拒绝非规范长度与未清零尾位。
- request.body / chunk.data 在 decodeMessage 入口校验；空串保持合法。
- 判据分成合法集合与非法集合，变异宽松实现即红。
- `spec/framed-transport-history.md` 留档；TODO `U-87` 与本文留档。

## Lessons

1. **协议校验不能依赖库的容错行为**。
2. **规范化重编码是最便宜的严格判据**：它同时覆盖长度、padding 和尾位。
3. **校验要放在消息入口**，不能假设消费方都会调用 fromBase64。
4. **空串是合法编码**，严格校验不能误伤空载荷。
