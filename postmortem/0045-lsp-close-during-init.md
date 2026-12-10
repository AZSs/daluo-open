# 0045 — LSP close 期间握手完成会复活 client

> 冻结于 2026-12-08。GitHub #133 用真实 stdio server（initialize 延迟 400ms）复现：
> close 后健康先 `未起`，握手完成后又变 `就绪` 且旧 PID 存活。体例见 `spec/postmortem.md`。

## Executive summary

`LspServer.ensure()` 在局部 client 上等待 `open()`，成功后无条件发布为 `this.client`。
并发 `close()` 只清当前 client/opening，无法关闭尚未发布的局部 client，也没有代次阻止晚到结果发布。
修复是 generation 代次：close 自增；ensure 捕获启动代次，late open 若代次已变就立即关闭该 client 并拒绝；
opening 收尾按身份清理，close→reopen 不会误清新一代。

## Impact

- 影响面：会话关闭/切根/重启时正在握手的 LSP server。
- 严重度：高。close 返回后出现活连接与孤儿 PID，后续工具可能把已取消的 server 当当前连接使用。
- 未波及：已发布 client 的正常 close、健康三态、重启路径、并发 ensure 去重。

## Timeline

- 2026-12-07：GitHub #133 报告 close 后握手完成复活 client。 [证据: file packages/lsp/test/close-during-init.test.ts:74]
- 2026-12-08：定位 ensure 无条件 `this.client=c`，close 看不到局部 client。 [证据: file packages/lsp/src/manager.ts:58]
- 2026-12-08：加 generation 取消与身份化 opening 收尾。 [证据: file packages/lsp/src/manager.ts:43]
- 2026-12-08：close-only 与 close→reopen 真进程 PID 判据转绿；LSP 69/69。 [证据: file packages/lsp/test/close-during-init.test.ts:74]

## Root cause

**共因：资源发布没有与生命周期代次绑定。** `ensure()` 的局部 client 在握手完成前不属于 manager，
close 无法枚举和关闭它；发布动作又没有检查“这次启动是否已被取消”。正确边界是：每次 close 代表一代结束，
任何启动于旧代的 late completion 都必须先销毁自己的资源，再以失败结束。

为什么此前没抓到：既有并发 ensure 判据只覆盖“两次 ensure 去重”，没有覆盖“ensure 在飞时 close”；
close 判据也只 close 已发布 client。

## Guardrails added

- `generation` 代次；`close()` 自增。
- late open 代次不符 ⇒ `c.close()` + reject，绝不发布。
- `openingClient` 保存尚未发布的在飞 client，close 立刻关闭，不等 initialize 超时。
- opening 收尾按 promise 身份判断，不误清 close→reopen 的新 opening。
- 判据：真实延迟 initialize 的 close-only、close→reopen、永不回 initialize、第三代 ensure 共享二代握手；
  旧 PID 必死，健康不复活；mock client 注入 open 完成→发布前 close 的微任务窗口，ensure 必须拒绝。
- `spec/c3-lsp.md` 同步；TODO `U-68` 与本文留档。

## Lessons

1. **发布资源要与代次绑定**：只看“打开成功”不够，还要看这次打开是否仍属于当前生命周期。
2. **close 必须能取消在飞初始化**：局部资源也要在取消时主动关闭。
3. **opening 清理要按身份**：否则旧代失败会清掉新代握手。
4. **PID 探活是清理类判据的硬证据**：只看健康状态会漏掉孤儿进程。
