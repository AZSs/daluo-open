# 0044 — `tools --json` stdout 被 SDK/插件日志污染

> 冻结于 2026-12-08。GitHub #134 用源码 CLI 复现：`tools --json` 的 stdout 前后出现飞书 SDK
> `[info]` ready 日志，整段不可解析。体例见 `spec/postmortem.md`。

## Executive summary

`daluo tools --json` 的分支没有隔离 stdout；插件里的飞书 SDK 直接写 `process.stdout`。
`run` 的逐行 stdout guard 不适用：tools 输出的是 pretty 多行 JSON 文档，单行不是合法 JSON。
修复是给 `tools --json` 安装整段隔离：隔离期间 stdout 全部改道 stderr，JSON 在内存收集，用安装前
原始 write 一次性写回，并改成单行紧凑 JSON；成功后隔离保持到进程结束，覆盖延迟日志。

## Impact

- 影响面：所有脚本/文档站/插件作者读取 `daluo tools --json` 的 stdout。
- 严重度：中高。一行噪声就让整段 `JSON.parse` 失败，命令不可机读。
- 未波及：text 模式的工具目录、插件工具装配、错误/装载报告（本来走 stderr）。

## Timeline

- 2026-12-07：GitHub #134 报告 `tools --json` stdout 含 SDK 日志。 [证据: file packages/cli/test/tools-stdout-e2e.test.ts:32]
- 2026-12-08：定位 tools 分支未隔离 stdout；逐行 guard 不适用于多行文档。 [证据: file packages/cli/src/run.ts:132]
- 2026-12-08：新增 stdout 整段隔离，JSON 内存收集后一次写回。 [证据: file packages/cli/src/stdout-guard.ts:61]
- 2026-12-08：真 CLI 噪声判据转绿；CLI 相关 17/17。 [证据: file packages/cli/test/tools-stdout-e2e.test.ts:32]

## Root cause

**共因：结构化命令只约定了“自己写什么”，没有隔离“别人也往 stdout 写”。** SDK/插件与 CLI 同进程，
`console.log` 直接落到 stdout；tools 的 JSON 又是整段文档，不能沿用 run 的逐行 JSON 守卫。
正确做法是在整段文档期间把 stdout 当成受保护区：其他写者一律改道，文档由命令结束时独占写回。

为什么此前没抓到：`tools.test.ts` 用假 io 直接收集字符串，完全不经过真 `process.stdout`；
插件工具判据也只关心目录内容，没有真 CLI stdout 合约。

## Guardrails added

- `installStdoutQuarantine`：隔离期间 stdout 全改道 stderr（带 `[stdout-guard]` 标记），并透传
  encoding/callback（异步回调，避免 SDK 挂起）。
- `tools --json` 在内存收集 JSON，用安装前原始 write 一次性写回；成功后隔离保持到进程结束。
- 判据：真 CLI 探针插件写普通日志 + 假 JSON 日志；NODE_OPTIONS 预载 beforeExit fixture 写延迟日志；
  stdout 可整体 `JSON.parse`、不含同步/延迟噪声，stderr 含全部噪声。
- `spec/cli-stdout-guard.md` 扩展适用范围；TODO `U-67` 与本文留档。

## Lessons

1. **结构化合约要覆盖同进程的其他写者**：不能只约束自家代码。
2. **逐行 guard 不等于整段文档 guard**：多行 JSON 需要 quarantine + 独占写回。
3. **假 io 测不到 stdout 合约**：必须真子进程看真实 fd。
4. **JSON 形噪声也要隔离**：否则逐行 guard 会把它当合法数据放行。
