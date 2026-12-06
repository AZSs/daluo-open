# Agent Harness 演进计划

> 这份文档记录 daluo 作为 Agent harness/runtime 的下一阶段推进方向。
> 目标不是继续堆叠能力，而是先证明现有运行时能够可靠完成真实编码任务，并且在中断、崩溃、恢复和重放场景下保持一致。

## 一、定位

daluo 当前已经具备一个 Agent runtime 的主要组成部分：

- 事件溯源的会话日志；
- Agent Runner 与声明式 steps 调度；
- 工具、权限、预算和超时治理；
- CLI/TUI、Web、Electron 多种宿主；
- MCP、LSP、memory、team、plugin 等扩展面；
- session replay、resume、workspace snapshot 和 turn changes。

下一阶段的重点不是“再增加多少能力”，而是回答四个问题：

1. 事实记录在哪里？
2. 进程崩溃后如何恢复？
3. 是否可以用 fake 环境稳定重放和测试？
4. 用户能否理解 Agent 当前到底做了什么？

任何新能力都应能明确回答这四个问题后再进入主流程。

## 二、总体路线

```text
基线盘点
  -> Golden Path
  -> 事件不变量
  -> Replay Harness
  -> 故障注入与恢复
  -> 真实任务 Benchmark
  -> 架构复杂度复盘
```

原则：**先建立可观测、可恢复、可量化的主路径，再扩展外围能力。**

## 三、阶段 0：建立基线

### 目标

记录当前实现的真实能力，不先进行大规模重构。

### 基线命令

```bash
npm run typecheck
npm test
npm run test:smoke
```

### 需要记录的指标

| 类别 | 指标 |
| --- | --- |
| 正确性 | 类型检查、单测、smoke 是否通过 |
| 任务能力 | 是否能完成 read -> edit -> test |
| 持久化 | 事件是否完整落盘 |
| 恢复 | 中断后是否可以 resume |
| 安全 | 未知副作用是否会被隐式重试 |
| 工作区 | 实际改动与展示的 turn changes 是否一致 |
| 成本 | token、耗时、重试次数、工具调用次数 |

基线结果应进入评测归档或测试报告，不要只写在散文文档中。

## 四、阶段 1：冻结 Golden Path

### 目标

先把一条最核心的真实编码任务做稳定：

```text
创建 session
  -> 读取文件
  -> 修改文件
  -> 运行测试
  -> 测试失败
  -> 继续修改
  -> 测试通过
  -> 中断
  -> resume
  -> 正确收尾
```

建议使用一个很小的 fixture 项目，例如 calculator：

- 增加一个 `divide` 函数；
- 明确处理除零；
- 补充测试；
- 运行测试并修复失败。

### 验收标准

1. Agent 修改了正确文件；
2. 没有修改范围外的文件；
3. 工具调用、结果和错误完整落盘；
4. 测试失败和成功都可以从事件中看到；
5. 中断后可以 resume；
6. resume 不会重复执行未确认的危险副作用；
7. CLI/Web 展示的改动与实际 snapshot 一致；
8. 最终状态可以由事件日志重新构建。

## 五、阶段 2：固定事件与状态不变量

### 1. 工具调用生命周期

每次工具调用都应该能够表达完整生命周期：

```text
tool_requested
  -> tool_started
  -> tool_finished | tool_failed | tool_interrupted | tool_unknown
```

不能只有一个模糊的“工具结果”，却无法判断工具是否真正启动、是否可能产生副作用。

### 2. Turn 边界

每个回合需要有清晰的开始和结束边界，至少能关联：

- turn 起始 workspace checkpoint；
- turn 结束 workspace snapshot；
- 本回合真实文件变化；
- 是否存在未知工具结果；
- 是否仍有未完成工作；
- 是否进入 post-processing。

当前相关实现集中在：

- `packages/core/src/agent/runner.ts`
- `packages/core/src/workspace/mutation-checkpoint.ts`
- `packages/core/src/workspace/snapshot.ts`
- `packages/server/src/turn-changes.ts`

### 3. 未知结果不能默认重试

对于发布、推送、删除、发送消息等有外部副作用的操作，如果日志只能确认“可能执行过”，resume 时必须进入未知状态：

- 默认暂停；
- 展示给用户；
- 用户明确确认后才继续；
- 或先执行状态检查而不是直接重试。

### 4. 派生状态必须可重建

以下内容可以缓存，但不能成为第二份事实：

- session summary；
- token usage；
- tool activity；
- turn changes；
- search index；
- UI timeline；
- memory candidates。

删除派生数据后，应能从事件和工作区状态重建。

## 六、阶段 3：建立 Replay Harness

### 目标

使用 fake LLM 和 fake tool runner，不依赖真实模型、网络或外部服务，稳定验证 Agent runtime。

建议新增测试辅助层：

```text
packages/core/test/harness/
├── fake-llm.ts
├── fake-tools.ts
├── event-fixtures.ts
├── replay-test-utils.ts
└── failure-injection.ts
```

### 必须覆盖的流程

- 普通任务完成；
- 工具失败后继续；
- 工具超时；
- 用户中断；
- 模型重试和 fallback；
- 上下文压缩；
- 权限拒绝和权限询问；
- 未知工具结果；
- 子 Agent 失败；
- resume 后继续执行。

Fake LLM 应能按预设返回文本、tool call 和错误，保证测试结果确定性。

## 七、阶段 4：故障注入与恢复

至少覆盖下面五类故障点：

1. 模型响应中断；
2. 工具执行中进程退出；
3. 工具完成但结果写入前进程退出；
4. turn 结束前进程退出；
5. snapshot 写入中断。

每个故障点都必须回答：

- 重启后能否恢复；
- 是否会重复副作用；
- 事件日志是否仍然合法；
- workspace 是否与日志一致；
- 用户是否能看到明确状态；
- 是否需要用户确认。

故障注入测试的重点不是模拟所有异常，而是锁住“不会静默丢事实、不会隐式重复副作用”这两条底线。

## 八、阶段 5：真实任务 Benchmark

建议先建立 5～8 个固定任务，而不是一次性追求大量用例：

1. 单文件编辑并补测试；
2. 测试失败后的定位和修复；
3. 跨文件重构；
4. 工具执行中断后恢复；
5. 权限确认流程；
6. 大工具输出和 result budget；
7. 模型请求失败、重试和 fallback；
8. 子 Agent 探索后由主 Agent 汇总执行。

每个任务至少记录：

```text
是否完成
修改文件数量
是否越界修改
工具调用次数
重试次数
token
耗时
是否成功恢复
人工介入次数
最终测试结果
```

Harness 的评估不能只看最终自然语言回答，必须同时看过程和状态一致性。

## 九、阶段 6：复杂度复盘

在 Golden Path、Replay 和 Benchmark 跑通之前，暂缓继续增加大量新抽象或外围功能。

对每个现有抽象重新检查：

| 抽象 | 复盘问题 |
| --- | --- |
| Step | 是否真的改善恢复、插入流程或单测？ |
| Context | 是否减少了隐式全局状态？ |
| Event | 是事实事件，还是把派生状态伪装成事件？ |
| Snapshot | 是否可以重新构建？ |
| Policy | 是否可以独立测试和解释？ |
| Plugin | 是否确实需要运行时扩展？ |
| Server state | 是否只是传输状态？ |

不要为了文件更少或更多而重构；只在职责混淆、状态重复、分支失控或测试困难时调整边界。

## 十、建议优先级

### P0：完成 workspace checkpoint / turn changes 边界

优先稳定当前涉及的：

- Agent Runner；
- mutation checkpoint；
- workspace snapshot；
- server turn changes；
- 对应的端到端测试。

### P1：增加 Golden Path fixture

证明真实任务可以稳定完成：

```text
read -> edit -> test -> fail -> fix -> pass
```

### P2：增加 fake LLM / fake tools / replay 测试

让核心流程不依赖网络和真实模型即可回归。

### P3：增加 crash injection

先锁住 resume、未知结果和 turn 结束前崩溃。

### P4：增加真实任务 benchmark

用数据评估可靠性、成本、速度和人工介入。

### P5：根据数据决定是否重构

不以“架构看起来更漂亮”为目标，而以降低失败率、恢复成本和新增能力成本为目标。

## 十一、完成定义

这一阶段完成的标志不是“新增了更多功能”，而是：

- 一条真实编码任务 Golden Path 稳定通过；
- 事件可以重放并得到一致状态；
- 关键崩溃点可以恢复；
- 未知副作用不会被默认重复执行；
- workspace 变化、turn changes 和事件日志口径一致；
- 真实任务 benchmark 有可比较的基线；
- 后续新增工具或决策点有明确的测试和恢复策略。

做到这些以后，再扩展更多 channel、plugin、team 或 UI 能力，风险会明显降低。