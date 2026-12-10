# 0057 — 远程 host 就绪被挂起 /health 拖过截止

> 冻结于 2026-12-08。GitHub #121 用真实 造远程Host、本地 HTTP server（接受连接但不响应 /health）
> 与 fake ssh 子进程复现：10.7s 后仍 pending，隧道未收。

## Executive summary

`默认等就绪` 只在循环前后检查 `Date.now()`，单次 `fetch(/health)` 没有超时/abort；半开隧道下该请求
永不 settle，10s 截止形同虚设。修复是每次探测带 AbortSignal，超时取 `min(1s, 剩余总预算)`；
总预算默认 10s，失败仍走统一 catch 并 SIGKILL 隧道。

## Impact

- 影响面：远程 host 启动/桌面连远端；半开 SSH 隧道、远端 HTTP 卡死。
- 严重度：高。启动永久挂起，用户看不到失败也无法自动恢复。
- 未波及：正常远端启动、token 换 cookie、隧道 argv、dispose。

## Timeline

- 2026-12-07：GitHub #121 报告 /health 挂起时 10s 截止不生效。 [证据: file packages/desktop/test/remote-host.test.ts:150]
- 2026-12-08：定位单次 fetch 无 AbortSignal。 [证据: file packages/desktop/src/remote-host.ts:100]
- 2026-12-08：每次探测加 abort，超时 min(1s,剩余预算)；总预算 10s。 [证据: file packages/desktop/src/remote-host.ts:104]
- 2026-12-08：挂起服务器判据转绿；desktop 141/141。 [证据: file packages/desktop/test/remote-host.test.ts:150]

## Root cause

**共因：只检查时间，不约束等待本身。** deadline 循环假定每个 `await fetch` 会很快返回；一旦 TCP
接通但 HTTP 不响应，循环永远回不到下一次时间检查。正确边界是每次等待都取“剩余预算”作为上限，
把 deadline 同时施加到单个操作上。

为什么此前没抓到：AC-46 只测正常远端和错 token，没有模拟半开/挂起 HTTP；fetch 在普通网络失败时
会及时 reject，掩盖了缺超时的问题。

## Guardrails added

- `/health` 每次探测带 AbortController；单次上限 1s 且不超过剩余总预算。
- 总预算默认 10s；超时错误仍是可行动的隧道提示。
- 失败路径 SIGKILL ssh 子进程（既有 catch 保持）。
- `/auth` 也使用同一总预算的剩余值并 abort；2xx / 非 2xx 响应体都立即 cancel（/health 与 /auth 只认状态/头部，不读 body）。
- 判据：挂起 /health + fake child ⇒ 800ms 内失败、SIGKILL；裸 等就绪 短预算有界；
  /health 通过但 /auth 挂起也在同预算内失败并 SIGKILL；2xx 与 503 响应体都会被 cancel。
- `spec/web-desktop-shell.md` AC-46 同步；TODO `U-80` 与本文留档。

## Lessons

1. **deadline 要包住单个 await**：只在外层 while 判时间挡不住挂起请求。
2. **AbortSignal 是预算的一部分**：剩余预算应传给每次探测。
3. **半开连接是独立失败态**：TCP 可连不等于 HTTP 可用。
4. **失败必须收子进程**：超时与异常共用同一条 SIGKILL 收尾。
