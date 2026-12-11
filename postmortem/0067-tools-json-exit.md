# 0067 — `daluo tools --json` 被渠道长连接句柄拖住不退出

> 冻结于 2026-12-11。GitHub #114：命令已输出完整 JSON，但进程 15 秒后仍被 timeout 杀掉；
> 默认渠道插件启动的 SDK event-dispatch/WebSocket 句柄继续保活。

## Executive summary

`daluo tools` 是只读一次性命令，但成功分支只 `return`，进程寿命由所有插件句柄决定。第三方 SDK 的
`close()` 不保证同步清掉 event loop 句柄，插件 disposer 也无法兜底未知句柄。修复是隔离前原始 stdout flush + 50ms 有界 drain 后显式退出。

## Impact

- 影响面：脚本、文档生成器、CI 调用 `daluo tools --json`。
- 严重度：中高（已拿到结果仍永久挂住，需外部超时杀进程）。
- 未波及：工具目录内容、插件工具、JSON stdout 合约、#134 延迟日志改道。

## Timeline

- 2026-12-10：GitHub #114 报告 `tools --json` 15s 不退出。 [证据: file packages/cli/test/tools-stdout-e2e.test.ts:76]
- 2026-12-11：红测用遗留 interval 插件复现 `spawnSync ETIMEDOUT`。 [证据: file packages/cli/test/tools-stdout-e2e.test.ts:76]
- 2026-12-11：加入 flush 后显式退出与 beforeExit 兼容。 [证据: file packages/cli/src/run.ts:49]
- 2026-12-11：遗留句柄/JSON/迟到日志组合转绿。 [证据: file packages/cli/test/tools-stdout-e2e.test.ts:76]

## Root cause

**共因：一次性命令没有“完成即退出”的生命周期边界。** Node 的事件循环会让任意第三方 interval/socket
决定进程寿命；插件 disposer 只能撤自己注册的句柄，无法保证 SDK 内部全部清空。

为什么此前没抓到：原测试只断言 stdout 恰好是 JSON；进程能很快退出是因为测试插件没有遗留句柄。

## Guardrails added

- 一次性只读命令用隔离前原始 stdout 做 flush 哨兵，等待 stdout/stderr 回调后 `process.exit(0)`。
- beforeExit 后给 50ms 有界 drain，保留同步/异步延迟日志；大 JSON 不截断。
- 退出前手动触发 `beforeExit`，保留 #134 延迟厂商日志改道 stderr 的语义。
- 失败路径仍按原退出码退出；不静默截断 JSON。
- 判据：遗留 interval 插件下 10 秒内退出、JSON 完整、插件工具在列表中、延迟日志仍在 stderr。
- `spec/tool-registry-history.md` 留档；TODO `U-90` 与本文留档。

## Lessons

1. **一次性命令需要明确的进程退出边界**，不能把寿命交给第三方句柄。
2. **显式退出前必须 flush stdout/stderr**，否则 JSON 可能被截断。
3. **beforeExit 语义要手动保留**，否则 #134 的延迟日志会消失。
4. **红测要模拟真实失败形态**：遗留 interval 比只断言输出更接近事故。
