# 0055 — 并发会话权限档串台

> 冻结于 2026-12-08。GitHub #123 用真实 createDaluoServer、两个 HTTP 会话与 LLM 边界屏障复现：
> B 会话升到 danger-full 后，只读 A 会话的 bash 写入工作区文件。体例见 `spec/postmortem.md`。

## Executive summary

服务端把会话生效权限档存在进程级 `effectiveProfile` 变量中。`/session-profile` 写入对应会话日志后
还调用全局 set，`/chat` 的 policy `getProfile` 闭包读这个全局值；并发会话因此共享“最后一次切档结果”。
修复是用 `AsyncLocalStorage` 保存请求级权限档：`/chat` 恢复本会话日志后绑定该请求的档，
`现档()` 读当前请求上下文，`/session-profile` 只写事件。复审又发现 `/team/wake` 也是 run 入口，
已改为先恢复会话日志、在请求档上下文中唤醒成员。

## Impact

- 影响面：同一 Web 服务承载多个会话时的所有权限判断（bash、文件写、外部访问、技能插值、Guardian）。
- 严重度：P0。只读会话可被另一会话升档后写入工作区，权限边界失效。
- 未波及：单会话切档、事件持久化、启动档缺省、工具装配缓存。

## Timeline

- 2026-12-07：GitHub #123 报告 B 升档后 A 的只读请求写入文件。 [证据: file packages/server/test/session-profile.test.ts:180]
- 2026-12-08：定位进程级 effectiveProfile 与 `/session-profile` 全局 set。 [证据: file packages/server/src/server.ts:380]
- 2026-12-08：改为请求级 AsyncLocalStorage；仅 `/chat` 绑定，external 路由只写事件。 [证据: file packages/server/src/server.ts:375]
- 2026-12-08：双会话真实 HTTP 判据转绿；复审补 `/team/wake` 绑档与 B 正向对照；server 694/694。 [证据: file packages/server/test/session-profile.test.ts:185]

## Root cause

**共因：权限档是会话事实，却被存成了进程事实。** 会话日志里的 `policy/profile` 才是唯一真相，
但运行时为了“用时才读”把它镜像到一个进程变量；多个会话并发时这个镜像只能表示最后一个写者。
同时 `/session-profile` 在写完日志后额外 set 全局，放大了跨请求污染。

为什么此前没抓到：既有 A/B 判据是串行跑两个请求，没有让两个会话同时处于运行中；
注释甚至把“并发时最后开跑的那个”写成已知边界，实际是权限越界。

## Guardrails added

- 请求级 `AsyncLocalStorage<PolicyProfile | undefined>`；`现档()` 读上下文 ?? 启动档。
- `/chat` 恢复本会话日志后绑定该请求档；并发请求各读各的。
- `/session-profile` 只写 `policy/profile`，不再改全局。
- `/team/wake` 先恢复会话日志并用 `请求档.run` 包住 `wakeMember`，后台成员继承会话档。
- 判据：A 等 LLM 时 B 升 danger-full 并发跑，B 必写 proof-b、A 的 proof-a 不存在、A 无升档事件；
  `/team/wake` 接线判据钉住绑档先于唤醒；真 HTTP 正反两臂证明成员继承会话档（只读不写、全权写）。
- `spec/policy.md` 决策 9 同步；TODO `U-78` 与本文留档。

## Lessons

1. **会话事实不要镜像成进程单例**：读时从会话上下文取。
2. **异步上下文比加锁更适合请求级配置**：并发请求天然隔离，不需要互相等待。
3. **旧注释里的“已知边界”可能是安全缺陷**：并发串台不能当行为说明。
4. **判据必须让两个会话同时活着**：串行 A/B 测不出共享可变状态。
