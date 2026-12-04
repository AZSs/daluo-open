# subagent 异步 spawn（多 agent 编排批 7）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 codex `spawn_agent`（异步 + wait + interrupt）、dsh continuable subagent（持久子会话）。对齐批 5 bash `run_in_background` 的「进程内 registry + 查询」模式。

## Problem Statement

subagent 现在是同步阻塞（`await` 子代理完成）。面对「spawn 多个长任务子代理，稍后统一收结果」的场景，同步会串行等待。需要：`subagent run_in_background` 异步 spawn → 返回 agentId → `subagent_query` 查状态/结果 → `subagent_stop` 停止。

## 关键决策

1. **异步 subagent = 进程内运行态（原则①豁免）**：`AsyncAgentRegistry`（agentId → 状态 + reply）进程死即灭、豁免进日志。对齐批 5 `BackgroundRegistry`（bash 后台）模式——同一类「异步任务 registry」，但任务类型是「子代理」非「child 进程」，故独立 registry 不泛化（bash/subagent 执行器差异大）。

2. **结果经查询回主**（对齐批 5 `task_output`）：后台完成后**只更新 registry，不 annotate `subagent/report`**——后台完成时主 EventLog 可能已跨 run 过时（旧实例 snapshot 的 seq 会撞新 run 已 append 的事件）。结果经 `subagent_query` 的 tool/result 进日志可回放。`subagent/start`（发起）仍落日志（发起即留痕）。**已知风险：异步结果不保证落日志**——LLM spawn 后若从不 query，结果只存 registry（进程死即灭），日志留悬空 `subagent/start`（发起有痕、结果无痕）。这是「进程内运行态豁免」的固有边界，不是 bug。

3. **subagent 加 `run_in_background` 参数**：true 时 spawn 异步返回 agentId（不 await）；false 走现有同步 await + `subagent/report`（start/report 成对语义不变）。

4. **`subagent_query`/`subagent_stop` 配套工具**：静态工具（访问单例 registry），**随 `enableSubagent` 装配（不进 `daluoTools`——producer 不在时是死工具）**。query 查状态 + reply（running=运行中 / 完成=reply / stopped/不存在=提示）；stop 标记 stopped。

5. **stop 真 abort**：标记 `stopped` + 触发 `AbortSignal`（贯穿 `AgentRunner.run` → request step → LLM `fetch` abort）——子代理 LLM 调用真被打断（非继续跑完）。abort 信号经 `AbortSignal.any` 与内部超时 controller 合并，外部 abort 传播 AbortError，request step catch 识别「被打断」→ 静默结束（不落错误事件、不触发 overflow/error 自愈）。**也贯穿工具执行**：`Tool.run(input, signal?)` 增可选 signal，tool-dispatch 从 `ctx.signal` 传入；bash 工具把 signal 透传给 `execFile`（stop 打断长 bash 如 npm install，不再等工具跑完）。

6. **主动引导**：subagent 工具标 `capability: 'subagent'`，request-step 装配 `SUBAGENT_PROMPT`（并行探索用 subagent + 长任务用 run_in_background 异步 + 续写用 subagent_send）——否则 LLM 不会主动想起异步（同步会阻塞，对齐批 5 bash run_in_background 的引导教训）。`subagent_query`/`subagent_stop`/`subagent_send` 随 `enableSubagent` 装配（不进 daluoTools——producer 不在时会是死工具）。

7. **resume 续写（subagent_send）**：给异步子代理发消息续跑——子代理 session 持久（`SUBAGENTS_DIR` 可寻址 logFile，非 mkdtemp 临时）。**两态语义**：
   - **已完成**：同 logFile 再 `runSubagent`（restore 已有 session + append user + 继续，上下文保留），同步 await 返回续跑 reply。
   - **运行中**：消息**入队消息邮箱**（registry `send`），子代理 `request step` 每轮 request 前 `takeMessage` 取一条 → append 为 `message/user`（下一轮 request 看到新指令，中途改方向/补充）。异步投递不阻塞主代理；子代理在「下一轮 request」软实时看到（不打断 LLM fetch 中的当前轮）。
   - 结果经 subagent_send 的 tool/result 进日志（已完成）或 subagent_query（运行中）。logFile 进程内持久（进程死即灭由 OS 清理）。

## 契约影响

**无新 SessionEvent**——异步 subagent 复用 `subagent/start`（发起）+ 查询 tool/result（结果）；registry 豁免进日志（进程内运行态）。

## Testing 判据

spawn 异步返回 agentId（不阻塞）；query 运行中 / 完成 + reply；stop 标记 stopped；registry 豁免（日志只有 subagent/start + tool/result，无异步任务专属事件）。
**+8（2026-09-22，G5-04）**：并发上限与槽位规则——见下节「演进」的判据清单。

## Out of Scope

异步结果自动 annotate `subagent/report`（seq 撞风险，走查询）；wait 阻塞 / 完成即推送通知（codex `wait_agent` 的「等完成再继续」、dsh `sendMessage` 推回）；子代理并发上限。
> **修订（2026-09-22，G5-04）**：「子代理并发上限」**已落地**（见下节），从本清单移出。
> 余下两条（自动 annotate report / wait 通知）仍不做，理由不变。

## 演进：后台子代理**并发上限与槽位规则**（2026-09-22，G5-04）

> 这一节已迁出（2026-11）：正文见 `async-subagent-history.md`（同名小节）。

## 演进（2026-10-31）：`subagent_stop` 交出**部分产出**（P1-6，kimi-code `93137cad2`）

> 这一节已迁出（2026-11）：正文见 `async-subagent-history.md`（同名小节）。

## 演进：`adoptInFlight`——接管在飞的 run（`P1-b`，2026-11-19）

前台子代理被中断时要把**已经在跑**的那条 run 转成后台任务（`spec/a3-subagent.md` 演进「前台→后台交接」）。
`spawn` 只接受「还没开始的 run」，所以 registry 增一个窄入口：

- `adoptInFlight({agentId, logFile, controller, run, label?, startedAt?})`：只登记任务 + 挂完成回调，
  **不**重新起子会话（logFile/agentId 由调用方给，与已落的 `subagent/start` 同一身份）。
- 三条不变量：①**容量上限照旧**（超限抛 `SubagentLimitError`，交接不是后门）；②`controller` 进
  `controllers` ⇒ `subagent_stop` 能打断它；③完成语义与 `spawn` 共用同一段「挂完成」（只在仍 running
  时写终态——被 stop 过保持 stopped）。
- 与 `spawn` 的共用：完成回调抽成私有 `挂完成`，两条入口行为不漂。

## 演进：`subagent_send` 续跑带回原工具集（issue #68，2026-11-19）

**问题**：后台 spawn 时把跑子代理用的工具集传给 `runSubagent`，但**没有存到任务上**；
`subagent_send` 续跑只传 `{ prompt, logFile, sessionId }` ⇒ `AgentRunner.run` 的
`registry.registerMany(input.tools ?? [])` 拿到空表，只剩自动注册的 `session_read`/`task_list`。
后果：续跑那轮模型看得到历史，却**没有 read/edit/bash**——「在它的上下文上继续」变成「让它空口回答」。
（`subagent_send` 的 identity 校验只防「cwd/工具集变了还硬续」，不提供工具本身。）

**做法**：`AsyncAgentTask` 增进程内字段 `tools`（原则①豁免：进程死即灭，续跑本来也只在同进程可用）；
`AsyncAgentRegistry.spawn(..., tools?)` 与 `adoptInFlight({ tools? })` 都记录起它时的工具集
（交接转后台也带上），`subagent_send` 续跑时原样传回 `runSubagent`。旧任务没有 `tools` ⇒ 不传
（行为与改动前一致，不假装）。

**边界（如实记）**：工具集是**进程内运行态**，不落日志；跨进程续跑（进程重启后）本来就不支持。
身份校验仍按**当前装配**比对（工具面变了照旧拒绝），与本字段互补：一个防错配、一个保证能力面不丢。

**测试**：`async-subagent.test.ts`（真 `AgentRunner` + 真 `read`：spawn 记录工具集 → 续跑那轮
**真读到文件内容**；工具集为空时该断言会看到「未注册工具」的错误结果）。

## 演进：终态子代理条目可回收（issue #65，2026-11-19）

**问题**：`AsyncAgentRegistry` 的 `tasks` / `controllers` / `inbox` **永不回收**（对照：后台任务
registry 有 `clearFinished()`）——长驻进程（TUI/serve）里 `task_list` 的历史子代理条目只增不减，
`controllers` 还持着已结束任务的 AbortController。属进程内运行态的无界增长（原则①豁免不等于可以漏）。

**做法**：补与 `BackgroundRegistry.clearFinished()` 对称的 `AsyncAgentRegistry.clearFinished()`：
删除**终态**条目的 tasks/controllers/inbox，**运行中的不动**；`POST /tasks/clear` 同时清后台任务与
终态子代理（`cleared` = 两者之和，页面那个「清空」才是全量）。

**边界（如实记）**：清理只动进程内表，不写日志（运行态豁免）；跨进程续跑本就不支持（registry 进程死即灭）。

**测试**：`async-agent.test.ts`（10 个终态 + 1 个运行中：清理后终态全消失、运行中保留）。

## 演进：`stop()` 先 abort、成了才写状态（2026-12-04，外部审计 `session-runtime.md`）

**问题**：原顺序是 `task.status = 'stopped'` → `task.finishedAt` → `controller?.abort()`。`abort()` 会
**同步**跑监听器（子代理 LLM 请求的 abort 处理就在里面），监听器抛错 ⇒ 异常冒到 `stop()` 的调用方，
而状态已经写成 `stopped`：任务其实还在烧 LLM 调用，却已经不是 running 了 —— `prune()` 会把它连同
`controllers` / `inbox` 一起删掉，之后再没有任何手段能停它。

**决定**：`abort()` 放前面并 try 住；没 abort 成功就**不声称停过**（回 `stopped: false`，状态留 `running`），
调用方据此自己决定重试还是上报。状态是「已停」的承诺，不能靠先写后办来兑现。

**判据**：`async-agent.test.ts`「abort 抛错 ⇒ 不许先把状态改成 stopped」——用 `adoptInFlight` 注入的
controller 当缝隙（那是工厂里唯一能从外部给 controller 的入口），撤回源码 ⇒
`expected [Function] to not throw an error but 'Error: 注入：abort 监听器抛错' was thrown`。
