# 0053 — 桌面窗口槽装配失败未回滚

> 冻结于 2026-12-08。GitHub #125 用真实 `造窗口槽()` 注入可观测 host 与抛错窗口工厂复现：
> reject 后 host.dispose 与 protocol.unhandle 都是 0。体例见 `spec/postmortem.md`。

## Executive summary

`造窗口槽()` 先创建 host、再注册 `app://` handler、最后构造 BrowserWindow，但没有失败回滚。
窗口构造抛错时函数直接 reject，返回对象中的幂等 `dispose()` 尚未创建，于是 host 和协议 handler 泄漏。
修复是把注册与开窗包进 try/catch，失败时 best-effort 注销 handler、释放 host，并原样抛出装配错误。

## Impact

- 影响面：窗口槽装配中的窗口构造失败、协议注册失败，以及未来任何新增装配步骤。
- 严重度：高。失败窗口不可达，但其 host/子进程/服务连接仍存活，协议分区残留 handler。
- 未波及：正常开窗、分区隔离、远端参数、成功路径的幂等 dispose。

## Timeline

- 2026-12-07：GitHub #125 报告装配失败后 disposed=0、unhandled=0。 [证据: file packages/desktop/test/window-slot.test.ts:47]
- 2026-12-08：定位 host/handle/造窗三段无 try/catch。 [证据: file packages/desktop/src/window-slot.ts:72]
- 2026-12-08：加失败回滚并保留原始错误。 [证据: file packages/desktop/src/window-slot.ts:73]
- 2026-12-08：造窗/协议注册失败双判据转绿；desktop 136/136。 [证据: file packages/desktop/test/window-slot.test.ts:47]

## Root cause

**共因：把“成功才返回的资源所有者”当成失败时也存在。** 幂等 dispose 只在成功路径创建，装配中途抛错
时无人负责已经创建的 host 和 handler。正确边界是：谁在本函数里创建资源，谁就在本函数里回滚；
清理错误不能覆盖原始装配错误。

为什么此前没抓到：AC-45 只测成功路径的分区、顺序与重复 dispose，没有注入装配失败；
注释虽写“装配失败三条路都会调 dispose”，实际失败路径没有对象可调。

## Guardrails added

- 协议注册与开窗包进 try/catch。
- 失败时 best-effort unhandle + host.dispose；清理异常被吞，原始错误优先。
- 协议注册本身抛错也释放 host。
- 判据：造窗抛错 ⇒ 原错误、host 收一次、unhandle 一次；handle 抛错 ⇒ 原错误、host 收一次。
- AC-45 扩写；TODO `U-76` 与本文留档。

## Lessons

1. **失败路径也需要资源所有者**：幂等 dispose 必须在资源创建后就有等价回滚。
2. **原错误优先**：清理是 best-effort，不能把因果关系换掉。
3. **回滚要覆盖每一步**：host 创建后、handle 后、开窗前都是可失败点。
4. **判据要注入失败**：只测成功路径的 dispose 会漏掉整类泄漏。
