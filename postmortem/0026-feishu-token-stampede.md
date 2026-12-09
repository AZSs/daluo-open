# 0026 — 飞书并发发送打爆 tenant_access_token 端点

> 冻结于 2026-12-08。GitHub #152 用真实 `创建飞书发送器()` + 注入 fetch 稳定复现：12 个并发 `send()`
> 在 token 响应返回前全部进入 token 端点。体例见 `spec/postmortem.md`。

## Executive summary

`取token()` 只在缓存有效期外直接发请求，没有保存「正在刷新」的 promise。并发发送在缓存同时失效时
各自发 token 请求；无模拟限流时 32 并发就是 32 次 token 请求，模拟限流时大部分消息在发送前失败。
修复是加一个实例级 `取token中` promise，所有并发调用共享同一次刷新；成功/失败后清空，失败可重试。

## Impact

- 影响面：飞书发送面所有并发消息；分片长消息会进一步放大并发发送数。
- 严重度：中高。token 端点限流会让本来合法的消息在发送前失败，状态不可预期。
- 未波及：消息体分片、单条发送流程、token 失效清缓存逻辑；这些判据保持绿。

## Timeline

- 2026-12-07：GitHub #152 报告 12 个并发 send 打 12 次 token、1 次消息；32 并发打 32 次 token。 [证据: file packages/plugin-feishu-channel/test/sender.test.ts:43]
- 同日：定位到 `取token()` 缓存未命中即 fetch，没有共享 in-flight 刷新 promise。 [证据: file packages/plugin-feishu-channel/src/sender.ts:101]
- 2026-12-08：新增红测（token 未返回前已见 12 次请求）；修复为 `取token中` single-flight。 [证据: file packages/plugin-feishu-channel/src/sender.ts:99]
- 同日：补并发刷新失败判据（共享 1 次失败、下一次重试成功）；plugin-feishu 全套 65/65。 [证据: file spec/im-channels.md:169]

## Root cause

**共因：缓存失效检测没有和刷新动作合成一个并发原语。** 「缓存为空 → 去取」是两个步骤，多调用方会同时
看到空缓存并一起进入 token 端点。正确形态是 single-flight：第一个调用负责刷新，其余 await 同一个 promise；
无论成功失败都要清掉 in-flight 标记，成功用缓存，失败让下一次重试。

为什么此前没抓到：既有测试都串行发送，只证明「第二次复用缓存」；没有覆盖「缓存同时失效时并发进入」。

## Guardrails added

- `取token中: Promise<string>`：并发调用共享同一次刷新；成功/失败 `finally` 清空。
- 刷新失败不缓存，下一次发送重新取 token；token 失效码仍清空缓存。
- 判据：12 并发 send ⇒ 1 次 token + 12 次消息；并发刷新失败 ⇒ 共享 1 次失败、0 消息，下一次重试成功；旧 token 迟到 99991663 不清新 token。
- token 失效清理加「当前缓存仍等于这条消息实际用的 token」守卫，防旧请求迟到把新 token 清掉。
- `spec/im-channels.md` 发送面第 9 条与 README 同步「并发单飞」；TODO `U-49` 与本文留档。

## Lessons

1. **缓存要配 single-flight**：只有缓存值没有 in-flight promise，冷启动/同时过期时必然 stampede。
2. **失败也要清 in-flight**：否则一次失败会把后续所有发送永久卡在已拒绝的 promise 上。
3. **并发测试要卡住刷新窗口**：只在 token 未返回时断言请求数，才能证明共享，不只是串行复用。
4. **失效响应要绑定 token 身份**：清理缓存前必须确认当前缓存仍是这次请求用的 token，否则迟到的旧失败会擦掉新凭证。
