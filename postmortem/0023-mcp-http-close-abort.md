# 0023 — MCP HTTP close 不中断在途请求

> 冻结于 2026-12-08。GitHub #155 由用户用本地可控 HTTP server 稳定复现：`close()` 后 `listTools()`
> 仍等到单请求 timeout。体例见 `spec/postmortem.md`；本条属提交前清单第 5 条（用户踩到的缺陷）。

## Executive summary

`McpHttpClient` 为每次 exchange / 通知创建独立的 AbortController，但实例没有保存这些 controller。
`close()` 只把 `closed/opened` 标志翻掉，在途 fetch 与 promise 完全不知道客户端已关闭，只能等各自的
`timeoutMs` 到点才 reject。修复是维护实例级 `inflight` 集合：请求发起时注册、结束时注销，`close()` 一次性
abort 全部在途请求；同时区分「客户端关闭」与「请求超时」两种 abort 原因。

## Impact

- 影响面：所有使用 `McpHttpClient` 的 HTTP MCP server；initialize、tools/list、tools/call 和无 id 通知都受影响。
- 严重度：中高。服务端挂起、反向代理不 flush、网络半开时，关闭客户端不会释放连接，调用方要白等一个超时周期。
- 未波及：stdio / SSE / WebSocket MCP 客户端；它们各自的 close 路径已有 abort/failAll。

## Timeline

- 2026-12-07：GitHub #155 报告 close 后在途 `listTools()` 仍等满 300ms timeout。 [证据: file packages/core/test/mcp/http.test.ts:113]
- 同日：定位到 `exchange()` / `notifyVoid()` 的 AbortController 只存在于局部，`close()` 无法触达。 [证据: file packages/core/src/mcp/http.ts:60]
- 2026-12-08：新增红测（close 后 302ms 才结束、signal 未 abort），确认与报告一致。 [证据: file packages/core/test/mcp/http.test.ts:129]
- 同日：实例新增 `inflight` Set；close 遍历 abort；exchange/通知 finally 注销；关闭归因与超时归因分开。 [证据: file packages/core/src/mcp/http.ts:133]
- 同日：对抗复审抓到「超时 abort 后 close 到达」会把超时误报成 `MCP 已关闭`；改为按 `AbortSignal.reason` 归因，并补 close 落在 open 续体前的复核。 [证据: file packages/core/src/mcp/http.ts:278]
- 同日：补同步 close、body 挂流、多并发、timeout-then-close、stateful reopen、SSE reader.cancel 判据；MCP 全套 97/97 通过，spec close 语义同步。 [证据: file spec/mcp-client.md:176]

## Root cause

**共因：资源控制器的作用域小于它的生命周期。** AbortController 在请求函数内创建、也只在该函数内可见；
`close()` 是实例级生命周期动作，却拿不到这些局部 controller。标志位只能阻止**之后**的新请求，不能影响
**已经在途**的 fetch/response body。正确形态是：实例持有所有在途 controller，请求结束时注销，close 时统一 abort。

为什么此前没抓到：现有测试覆盖了「超时 abort」，但超时是请求自己触发的，不经过 close；close 只测了
「关闭后再调用明确报错」，没有测「关闭时正在调用」。

## Guardrails added

- `McpHttpClient.inflight`：exchange 与 notifyVoid 都注册 controller，finally 注销，防泄漏；加入后复核 closed，封 close/add 竞态。
- body/SSE reader 用可中止包装，close 不依赖 fetch 是否把 signal 透传到流。
- `close()`：标记 closed 后 abort 全部在途 controller，并清空集合。
- abort 归因：close 用 `AbortSignal.reason` 标记；只有本次 abort 是 close 才报 `MCP 已关闭`，超时后 close 不会改写原因。
- `packages/core/test/mcp/http.test.ts` 两条新判据：在途 exchange、stateless 通知都在 close 后立即 abort。
- `spec/mcp-client.md` 更新 close 语义；TODO `U-46` 与本文留档。

## Lessons

1. **关闭是实例级动作，必须能触达实例级所有在途资源**：只翻标志位不算 close。
2. **每个 AbortController 都必须有 owner**：局部变量拥有的 controller 只能被局部超时控制，外部生命周期碰不到。
3. **测试要覆盖“关闭时正在调用”，而不只是“关闭后再调用”**：后者只能证明入口检查，证明不了在途请求被终止。
4. **错误归因要分开且要绑定本次 abort**：用全局 `closed` 判原因会被后续状态污染；原因必须随本次 AbortSignal 一起传。
