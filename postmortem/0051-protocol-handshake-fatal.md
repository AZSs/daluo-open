# 0051 — 协议握手版本不符后连接未释放

> 冻结于 2026-12-08。GitHub #127 用真实 createClient + attachFramedCarrier 复现：ready reject，
> 但 transport.close 调用 0 次。体例见 `spec/postmortem.md`。

## Executive summary

客户端收到版本不符的 `hello` 或 `hello_error` 时只 reject 握手 Promise，没有走统一致命路径。
底层传输保持打开、回调仍活跃、在飞请求不会失败；调用方只看到 ready 失败，不知道还要手动 close。
修复是让两条握手失败分支都调用幂等的 `致命()`：reject 握手、清状态、失败在飞、关闭 transport，
并在已关闭后忽略后续入站帧。

## Impact

- 影响面：所有协议客户端握手版本不匹配/被拒绝路径。
- 严重度：高。连接和回调泄漏，调用方只处理 ready 失败也无法释放资源。
- 未波及：正常握手、请求/流式传输、carrier 侧版本拒绝语义、坏帧致命路径。

## Timeline

- 2026-12-07：GitHub #127 报告 ready reject 但 transport.close 为 0。 [证据: file packages/protocol/test/client.test.ts:101]
- 2026-12-08：定位 hello/hello_error 只调 握手拒，未走 致命。 [证据: file packages/protocol/src/client.ts:141]
- 2026-12-08：两条握手失败统一走幂等致命终态，并忽略关闭后入站。 [证据: file packages/protocol/src/client.ts:128]
- 2026-12-08：hello_error 与裸端错版本 hello 双判据转绿；protocol 39/39。 [证据: file packages/protocol/test/client.test.ts:101]

## Root cause

**共因：握手失败没有被定义成协议终态。** Promise reject 只通知调用方，不释放 socket/transport；
`致命()` 是既有的统一收口，但版本分支绕过了它。另有两处次生风险：致命路径不幂等会重复 close，
关闭后入站帧仍可能进状态机。

为什么此前没抓到：既有版本判据只断言 `ready()` reject，没有观察 transport.close/callback；
carrier 侧也有 hello_error 判据，但它只证明报文内容，不证明客户端释放连接。

## Guardrails added

- hello 版本不符、hello_error 都走 `致命()`。
- `致命()` 幂等：只 reject/失败/close 一次，并清握手 resolver。
- 已关后 `收字节` 忽略后续帧；`close()` 复用致命路径，onClose 不重复结算。
- 判据：hello_error / 错版本 hello 都只 close 一次，后续 fetch 不达载体，重复 close 幂等；
  握手成功后断连的 fetch 快速 reject；迟到 onError/onClose 不二次 close；
  hello 与 onClose 同 tick 到达时 ready 仍 reject。
- `spec/framed-transport.md` 同步；TODO `U-74` 与本文留档。

## Lessons

1. **Promise reject 不是资源清理**：失败终态要同时收连接和在飞操作。
2. **致命收口必须幂等**：onClose/显式 close 会重复触发。
3. **关闭后仍可能有排队帧**：状态机入口要丢弃。
4. **判据要看 close 次数**：只断言 ready 失败会漏掉整类资源泄漏。
