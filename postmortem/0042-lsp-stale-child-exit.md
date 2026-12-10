# 0042 — LSP 旧 child 延迟 exit 污染重开连接

> 冻结于 2026-12-08。GitHub #136 用真实 stdio server（SIGTERM 延迟 300ms 退出）复现：
> close→open 后健康先「就绪」，旧进程退出时变成「死了」。体例见 `spec/postmortem.md`。

## Executive summary

`LspStdioClient.open()` 为每个 child 注册的回调直接修改实例级共享状态（`opened`、`退出原因`、
`pending`、`buf`），没有校验事件是否来自当前 child。close→open 后旧 child 延迟退出，会把新连接标死并
`failAll()` 新请求。修复是所有 child 回调先做身份校验（`this.child === child`），旧事件忽略；
open 时清空收流缓冲；open 失败只关自己的 child。

## Impact

- 影响面：同一个客户端 close→open / 重启路径；所有 LSP 请求与健康判断。
- 严重度：高。新连接明明可用却被报死，在飞请求被旧进程事件打断，上层可能继续重启/放弃。
- 未波及：首次 open、正常 current child 退出、健康三态本身、分帧与请求配对。

## Timeline

- 2026-12-07：GitHub #136 报告旧 exit 后健康变「死了」。 [证据: file packages/lsp/test/stale-exit.test.ts:57]
- 2026-12-08：定位到 exit/error/stdout/stderr 回调无 child 身份检查。 [证据: file packages/lsp/src/client.ts:211]
- 2026-12-08：四个回调加身份守卫；open 清 buf。 [证据: file packages/lsp/src/client.ts:213]
- 2026-12-08：真实延迟退出判据转绿；LSP 62/62。 [证据: file packages/lsp/test/stale-exit.test.ts:57]

## Root cause

**共因：共享实例状态被多个代际的 child 回调写。** 每次 open 都是新 child，但回调闭包没有把“我是谁”
带进状态更新；旧事件仍有写权限。正确边界是 current child 身份：只有当前 child 的数据/错误/退出能影响
当前连接；旧 child 的事件只能被丢弃。

为什么此前没抓到：既有重启判据在旧 child 退出后才 open 新连接，没有覆盖“旧 exit 在新连接建立之后才到”
的窗口；也没有检查旧 stdout 污染新 buf。

## Guardrails added

- stdout/stderr/error/exit 全部先校验 `this.child === child`。
- `open()` 清空 `buf`，新连接不继承旧半帧。
- 判据：真实延迟退出 server 在退出前写半帧；旧 exit 后健康仍「就绪」、pid 不变、新连接 request 仍兑现；
  另让第一代 child 留下不完整帧，重开清 buf 后仍能握手+请求；第一代握手卡住并发重开时，
  第一代失败不得关掉第二代；并发 open 共享同一在飞握手，第二个不提前报成功。
- `spec/c3-lsp.md` 同步；TODO `U-65` 与本文留档。

## Lessons

1. **跨代际资源回调必须带身份**：闭包知道事件，但共享状态不知道它属于哪一代。
2. **重启路径要覆盖“旧事件迟到”**：只在旧进程完全退出后测新连接，会漏掉真实窗口。
3. **数据面也要守身份**：旧 stdout 能污染新 buf，和 exit 一样危险。
4. **健康状态必须有代际语义**：当前 child 的状态只能由当前 child 改写。
