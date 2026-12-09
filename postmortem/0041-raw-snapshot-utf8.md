# 0041 — rawSnapshotMaxBytes 被 UTF-16 slice 突破

> 冻结于 2026-12-08。GitHub #137 用真实 PTY 复现：128 字节上限的快照实际 248 字节。
> 体例见 `spec/postmortem.md`。

## Executive summary

`TerminalSession.ingestRaw()` 在超过 `rawSnapshotMaxBytes` 时调用 `rawBuffer.slice(-max)`。
`String.prototype.slice` 的单位是 UTF-16 code unit，不是 UTF-8 字节；emoji/中文因此突破字节预算，
还可能从代理对中间切开，留下损坏字符。修复是新增 `trimRawSnapshot`，在 UTF-8 字节空间取尾部并跳过
续字节，随后保留换行后起留的展示口径；`ingestRaw` 改成只调用它。

## Impact

- 影响面：所有真 PTY / 面板原始快照，尤其含 emoji、中文、宽字符的输出。
- 严重度：中高。配置的字节上限被静默突破，页面的重连回铺可能携带半个代理对。
- 未波及：净化后的回滚文本、模型侧行式输出、正常 ASCII 输出。

## Timeline

- 2026-12-07：GitHub #137 报告 128 字节上限实测 248 字节。 [证据: file packages/terminal/test/session.test.ts:461]
- 2026-12-08：定位到 `ingestRaw` 的 `String.slice(-max)`。 [证据: file packages/terminal/src/session.ts:677]
- 2026-12-08：实现 UTF-8 字节尾部裁剪并接入 `ingestRaw`。 [证据: file packages/terminal/src/session.ts:223]
- 2026-12-08：纯函数 + 真 PTY emoji 判据转绿；terminal 65/65。 [证据: file packages/terminal/test/session.test.ts:409]

## Root cause

**共因：把 UTF-16 长度当字节长度。** 字符串 API 的索引与切片按 code unit 计数，而预算来自网络/内存字节口径。
在包含非 ASCII 字符时两者不等；代理对还可能被切一半。正确做法是在 UTF-8 字节 buffer 上定位尾部，
再解码回 well-formed 字符串。

为什么此前没抓到：既有原始流用例只用 ASCII（SGR/可见文本），字节长度与 code unit 长度恰好一致；
也没有对 `rawSnapshotMaxBytes` 的直接上限断言。

## Guardrails added

- `trimRawSnapshot(text, maxBytes)`：UTF-8 字节尾部、跳过续字节、保留换行后起留；
  未超限也走 `toWellFormed()`，不让孤立代理漏进快照。
- `ingestRaw` 不再用 `String.slice` 做预算。
- 判据：`max=0..20` 逐值检查字节上限、well-formed、尾部关系；另钉恰等上限、换行后起留、
  非整数向下取整、NaN 钳 0、孤立代理修成 well-formed；真 PTY 300 emoji 快照 <=128 字节。
- `spec/web-terminal.md` 补 UTF-8 字节口径；TODO `U-64` 与本文留档。

## Lessons

1. **字节预算必须用字节 API**：UTF-16 length/slice 不能替代 `Buffer.byteLength`/UTF-8 buffer。
2. **尾部截断要跳过续字节**：否则会产生损坏字符，页面回铺就坏。
3. **ASCII 用例会掩盖编码缺陷**：上限类判据必须带多字节样本。
4. **配置上限要有直接断言**，不能只验证“有快照”。
