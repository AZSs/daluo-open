# 0043 — LSP 未结束帧前缀绕过帧上限

> 冻结于 2026-12-08。GitHub #135 用真实 stdio server 复现：initialize 后 20MiB 无分隔符输出，
> 客户端仍「就绪」，缓冲 20,971,520 字节。体例见 `spec/postmortem.md`。

## Executive summary

`LspStdioClient.onData()` 找不到帧分隔符时直接返回；`MAX_FRAME_BYTES` 只在识别出 `Content-Length`
之后才检查。未结束的头部/垃圾字节因此没有任何预算，能无限累积。修复是对“无分隔符且超上限”和
“分隔符位置本身超上限”都判协议违规：清缓冲、kill child、健康转「死了」。

## Impact

- 影响面：所有 LSP stdio 连接；外部/被污染的 server stdout。
- 严重度：高。一个不守协议的 server 可让客户端内存无界增长，且健康状态仍显示可用。
- 未波及：合法多帧、单帧长度超限（既有判据）、UTF-8 跨 chunk、请求配对。

## Timeline

- 2026-12-07：GitHub #135 报告 20MiB 无分隔符缓冲仍「就绪」。 [证据: file packages/lsp/test/lsp.test.ts:197]
- 2026-12-08：定位到 `onData` 无分隔符即 return。 [证据: file packages/lsp/src/client.ts:355]
- 2026-12-08：新增 `protocolViolation`；无分隔符超限与超长头都断开。 [证据: file packages/lsp/src/client.ts:352]
- 2026-12-08：真实 16MiB+ 无分隔符判据转绿；LSP 64/64。 [证据: file packages/lsp/test/lsp.test.ts:197]

## Root cause

**共因：预算检查挂在了“已识别帧”之后。** 帧分隔符是识别 Content-Length 的前提；找不到分隔符时，
代码把这条路径当成“还没收完，继续等”，却没有给“等”本身设上限。未结束前缀和超长头都能绕过正文上限。
正确边界是：没有可解析帧时，缓冲本身也必须 ≤ `MAX_FRAME_BYTES`。

为什么此前没抓到：既有超限判据只测“已有 Content-Length 且声明值超大”；没有覆盖“根本形成不了帧”的流。

## Guardrails added

- `protocolViolation(reason)` 统一清 buf、写退出原因、**立即 failAll 在飞请求**、kill 当前 child；
  exit 不得覆盖已记录的坏帧原因。
- 无分隔符且 `buf.length > MAX_FRAME_BYTES` ⇒ 违规。
- 分隔符 index > `MAX_FRAME_BYTES`（超长头）⇒ 违规。
- 既有 Content-Length 超限复用同一 helper。
- 判据：真 stdio 恰好 `MAX_FRAME_BYTES` 仍就绪，多 1 字节即「死了」且日志点名分隔符；
  server 延迟 1.5s 退出时在飞请求仍当场以“协议违规”失败；超长帧头也断开，且 exit 后健康原因仍保留“坏帧”。
- `spec/c3-lsp.md` 同步；TODO `U-66` 与本文留档。

## Lessons

1. **“等更多数据”本身要有上限**：否则等待路径就是无界缓冲。
2. **预算检查不能依赖已解析帧**：解析前的原始缓冲同样不可信。
3. **头也要有上限**：超长 Content-Length 头可绕过只看正文的实现。
4. **协议违规要同时改健康**：只清缓冲不杀进程，会让坏 server 继续写。
