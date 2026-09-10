# todo_write：agent 进度清单（工具对齐批次 2）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode TodoWrite / dsh todo_write / sirius-base todowrite——agent 维护多步任务进度清单。契约演进加入 `todo/update` 事件。

## Problem Statement

agent 收到多步任务时没有进度载体：改到一半不知道已经完成哪些步骤、剩哪些，跨多轮/多工具调用容易丢步骤、重复干。需要一个**跨轮持久**的进度清单（todo list），让 agent 规划并跟踪步骤状态。

## 关键决策

### 1. todo 必须进事件日志（`todo/update` 事件）

**结论：`todo/update` 是 SessionEvent，不是进程内运行态。** 三条理由（前两条是硬证据）：

1. **跨轮丢失**：chat 每条输入调一次 `runner.run`，每次 `EventLog.restore` 重建、`readSet`/`fileState` 是 per-run。任何不进日志的 agent 状态在下一用户回合即蒸发。
2. **compaction 会擦掉「从 tool-call input 反推」的路**：todo 最近一份在 assistant 的 tool-call input 里，但 fold 的 compaction 分支会 `toolCalls.delete` + `messages` 替换。靠扫 toolCalls 反推的计划，一次压缩就没了——**只有 fold 自己拥有的字段不被 compaction 触碰**。
3. 原则①判据「能否从日志重放重建」：LLM 的计划是模型产物、非日志的确定函数——**不能重建 → 必须落日志**。

### 2. 全量替换语义（幂等）

`todo/update { todos: Todo[] }` 整表覆盖 `state.todos`（fold 整表替换，非差分合并）。模型重写清单时**沿用已有 id**（保持稳定），不做服务端 id 对账（v1 不做差分合并状态机——复杂且易错）。

### 3. 工具形态

- `createTodoWriteTool(annotateTodo: (todos: Todo[]) => Promise<void>): Tool`——工厂注入（append 事件需主会话 EventLog，由 AgentRunner.run 装配）。
- `run`：校验（id/content 非空、status 三态）→ `annotateTodo` 落事件 → 回显渲染清单。
- 无条件装配（runner 无条件加 `todo_write`——基础能力，非开关控制）。
- `maxResultSizeChars: 10_000`。

### 4. 指引

`TODO_PROMPT`（system-prompt 可装配模块，同 MEMORY_PROMPT）：装配 todo_write 时追加「多步任务先规划写 todos、逐项更新、保持 id 稳定」。不进静态 system 之外机制。

## 契约影响

- `schema.ts`：`TodoSchema`（id/content/status 三态）+ `TodoUpdateSchema`（`todo/update`）+ union 成员 + `Todo`/`TodoUpdate` 类型导出。
- `fold.ts`：`FoldedSession.todos: Todo[]`（`emptySession` 加 `todos: []`）+ foldEvent `case 'todo/update'`（整表覆盖）。**compaction 不触碰 todos**（fold 自有字段）。
- 同 commit 改 `spec/session-event.md`（演进加入节）+ `spec/fold.md`（Out of Scope 修订）+ schema.test（todo 用例 + 演进防线仍绿）+ fold.test（投影 + compaction 后 todos 仍在）。

## Testing 判据

- schema：`todo/update` 合法 parse、缺 todos/错 status enum fail loud、空 todos 合法。
- fold：整表覆盖（最新一份胜出）；**compaction 后 todos 仍在**（钉死「tool-call 反推会丢」的设计理由）；空态 `todos === []`。
- 工具：合法 → append 事件 + 回显；非法载荷（缺 id/content/错 status）→ error 不落事件。
- 跨轮持久化 E2E：回合 1 todo_write → 回合 2 restore 后 `state.todos` 仍在 + 日志含 `todo/update`。

## Out of Scope

- 服务端 id 对账 / 差分合并状态机（v1 全量替换，模型保持 id 稳定即可）。
- goal（那是批次 4，语义 = 一个会话目标，区别于 todo 的多步骤清单）。
- todo 的 TUI/可视化呈现。
