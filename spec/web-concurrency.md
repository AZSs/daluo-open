# 会话级并发闸：`POST /chat` 的准入上限

> 状态：**accepted（2026-12-02 落地）**。来源：下游审查清单 #5——`packages/core/src/agent/async-agent.ts` 只限**子代理**并发（默认 20），
> `/chat` 入口没有任何上限，也没信号量。这是「单用户本机工具」的合理默认，但不是服务端形态的默认。
> 机检闸：`scripts/check-spec-scenarios.ts`。

## 要解决什么

一个进程能同时接多少条 `/chat`，今天取决于客户端发多快。每条 run 都会：占一个 LLM 连接、写一份 JSONL、可能起 MCP/LSP 子进程、
跑 bash。编排器（或一个忘记限流的脚本）一次打进来几十条，结果是内存、子进程、provider 速率一起炸，而且**没有任何一处会提前说不**。

已有的三处「限制」都不解决这件事：

| 现有机制 | 管什么 | 为什么不是准入 |
|---|---|---|
| `DEFAULT_MAX_CONCURRENT_SUBAGENTS=20` | 一个会话内**后台子代理** | 主 run 本身不受限 |
| writer 锁（`claimWriterLockOrThrow`） | **同一个会话文件**同时只许一个写者 | 不同会话可以并发任意多 |
| 切根时的 409 `busy` | 「有会话在跑就别切根」 | 只是拒绝切根，不拒绝开跑 |

## 决策

1. **闸在 `POST /chat` 入口，按「进程内活跃 run 数」计**（`runs.list({ status: 'running' }).length`，跨会话）。
   在写任何东西**之前**判：被拒的请求不建会话文件、不写日志、不占 run 记录。顺序在既有的
   「解析 body → 建/续会话 → 登记 run」之前，只晚于授权与信任围栏。
2. **上限**：新旋钮 `DALUO_SERVE_MAX_CONCURRENT_RUNS`，正整数；`0` = 不限。
   - **缺省：本机形态不限（0，行为与改动前逐字相同）；对外模式（声明了公开源）缺省 4。**
   - 为什么两套缺省：本机是单用户工具，界面开几个标签页并发是正常用法，给个默认上限等于给既有使用回退；
     对外模式是编排器/多用户面，缺省必须有个闸——把它交给部署方每次都记着设，等于没有默认。
   - 显式设了就两边都按它（本机想自限也可以设）。
3. **满了就快速失败**：`429` + `code: 'too-many-requests'` + `retryAfterSeconds`（响应头同时给 `Retry-After`）。
   **不做有界等待队列**：等待会把 SSE 长连接与请求超时搅在一起，而编排器对 429 + Retry-After 的处理是现成的；
   浏览器侧已有 `/queue`（给**正在跑**的 run 插话）这条正路，不需要第二个排队语义。
4. **可观测**：`GET /runs` 的响应加 `limit: { maxConcurrent, active }`（加字段是兼容的；它本来就有 `running` 计数，
   只是没有上限可对照）。不挂 `/running`（那是**按会话**的读数口）、也不挂 `/ready`：满载**不该**让实例从流量里摘掉
   （它还能接，只是要等）。
5. **不动的东西**：同会话第二个 `/chat` 仍由 writer 锁拒（闸不改变它的错误）；`/queue`、`/interrupt`、切根的 409 都不受影响；
   `/chat` 之外的路由（会话读、文件、git）不受闸约束——它们是读/短事务。
6. **旋钮非法值装配期 fail loud**（与其它旋钮同规矩），由 `createDaluoFetch` 统一校验。

## 用户故事

- 作为**把 daluo 当共享执行器接进来的平台**，我要**给一个进程能同时跑的会话数设上限，满了立刻告诉我等多久**，以便**一次批量提交不会把内存、子进程与 provider 速率一起打爆**。（优先级：P1）
- **为什么是这个优先级**：没有它，唯一的上限来自上游 provider 的 429 或 OOM——那时已经晚了；而且「谁被拒、为什么」在日志里查不到。

**独立测试**：`packages/server/test/concurrency-gate.test.ts`——它独立证明「满载拒、拒了不留痕、没满照常、本机默认不限、对外默认 4、坏值装配期抛、`/running` 报上限」。

## 验收场景

- AC-1：假设 `DALUO_SERVE_MAX_CONCURRENT_RUNS=1` 且已有一条 run 在跑（慢 mock），当再来一条 `POST /chat`，则返回 429、`code` 为 `too-many-requests`、头里有 `Retry-After`、体里有 `retryAfterSeconds`；先那条 run 不受影响；两条同时到达时也最多一条进入，另一条 429（准入原子）。
- AC-2：假设闸拒了第二条 `/chat`，当检查工作区，则没有为它新建任何会话文件、也没留下 run 记录（拒绝发生在写任何东西之前）。
- AC-3：假设 `DALUO_SERVE_MAX_CONCURRENT_RUNS=2` 且只有一条在跑，当再来一条 `POST /chat`，则照常 2xx（闸只拦超出上限的那条）。
- AC-4：假设本机形态（未声明公开源）且没设旋钮，当同时发起两条 `POST /chat`（慢 mock），则两条都照常执行（缺省不限 = 行为与改动前逐字相同）。
- AC-5：假设对外模式（声明了公开源）且没设旋钮，当同时发起 5 条 `POST /chat`（前 4 条慢 mock），则第 5 条 429（对外缺省 4）。
- AC-6：假设 `DALUO_SERVE_MAX_CONCURRENT_RUNS=0`，当并发发起 3 条 `POST /chat`，则三条都执行（`0` = 显式不限）。
- AC-7：假设旋钮写了非法值（`-1` / `abc` / `1.5`），当装配服务，则抛错并点名该旋钮。
- AC-8：假设有 run 在跑，当 `GET /runs`，则响应带 `limit: { maxConcurrent, active }`，`active` 与正在跑的条数一致，`maxConcurrent` 为 `0` 表示不限。
- AC-9：假设上限设 1 且同一会话已有 run 在跑（此时已满载），当对它再发 `/chat`，则回 **429**（闸先拦于任何会话级判定）；闸不改变同会话互斥的既有语义——**未满载时**对同一会话重复发 `/chat` 的行为由 writer 锁（跨进程）与日志一致性（`LogExternallyModifiedError` ⇒ 409 `busy`）负责，不在本片断言。
- AC-10：假设一条 run 在跑，当它结束（成功或失败）后，则活跃数回落、下一条 `/chat` 能进（闸在 finish 后释放，不泄漏槽位）。

## 边界情况

- **计数以 run 注册表为准**：它是「在跑的 run」的唯一事实源（`/running`、切根的 busy 判定、`?mine=1` 都读它）。闸不另建计数器——
  两处计数必然漂（本仓记过多次「同一事实两个来源」的事故）。
- **被中断的 run**：`/interrupt` 或客户端断开后 run 以 `cancelled` 收尾，槽位同样释放（`finish` 是唯一出口）。
- **异常路径**：`/chat` 内部抛错也走 `finally` 的 `finish`，所以槽位不会因为异常泄漏。
- **原子准入**（#120）：`createRunAdmission` 同步把「真实 running + 本闸 reserved」相加并在同一临界区占位；
  读 body 前 acquire，`runs.start` 后释放预留、由真实 run 计数接管；所有早退/异常都 finally 释放。
- **多 host（桌面多窗口）**：每个 host 一份 `runs` 注册表 ⇒ 闸是 per-host 的；与「每窗口一份独立 host」的既有决策一致。
- **writer 锁只拦跨进程**（2026-12-02 实测）：`claimWriterLockOrThrow` 按 pid 认，**同进程**的第二个 run 领锁会成功，
  真正的冲突在写日志时以 `LogExternallyModifiedError` 暴露（HTTP 面 409 `busy`）。所以「同会话并发」不是被闸也不是被锁
  在入口拦住的——闸只保证「进程级总量」，同一会话的并发语义留给既有机制。

## 非目标（明确排除）

- **有界等待队列**：见决策 3。真需要等的场景（浏览器一次提交多条）应走 `/queue` 的插话语义或客户端自己退避。
- **按会话/按租户的配额**：这一版只有一个进程级上限；按 principal 配额需要身份体系（Out of Scope，见 `spec/web-transport.md` §8）。
