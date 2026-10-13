# 多轮会话续跑（chat / restore-or-create）

> 状态：**accepted（已实现，typecheck 0 错 + 续跑 3 + chatLoop 2 用例全绿 + 真实 chat 冒烟 exit 0）**。让 daluo 支持多轮对话：同一会话（同一 JSONL）上问一句答一句，LLM 有完整上下文（fold 态含历史 + 每轮 tool 结果）。
> `daluo run` = 单次新会话；`daluo chat` = 交互式多轮续跑同一会话。
> EventLog.restore 已就位；本 spec 接成可用形态。

## Problem Statement

AgentRunner.run 总是 `EventLog.create`（新会话，seq 从 1 起、append created）。想多轮：用户问 A → agent 答（含 tool 循环）→ 用户追问 B → agent 看 A 的上下文答 B。但 run 无法续跑既有 log——每次都是全新会话，LLM 无记忆。且 CLI 只有单次 `run`，没有交互循环。

## Solution

1. **run 自动 restore-or-create**：logFile 存在 → restore（续跑，不重复 append created，只 append user）→ 跑循环；不存在 → create（新会话）。log 文件路径 = 会话身份。
2. **CLI `daluo chat`**：交互式一问一答，同一 session 续跑。

### 领域语言

**续跑（continue）**：在既有会话日志上追加一轮（append user → agent 循环 → append assistant），fold 态含全部历史。
_Avoid_: 每次重开新会话（LLM 无记忆）。

## User Stories

1. 作为用户，我想对同一会话追问（第二句基于第一句上下文），以便多轮协作。
2. 作为用户，我想 `daluo chat` 里一问一答连续进行，以便自然对话。
3. 作为核心，我想续跑不重复 append session/created（历史已有），以便日志单一真相无重复。
4. 作为核心，我想续跑时 seq 从历史末尾续（append 校验已保证单调），以便 fold 正确。

## Implementation Decisions

### 1. AgentRunner.run 自动 restore-or-create

```ts
async run(input: RunInput): Promise<RunOutput> {
  const log = await EventLog.restore(input.logFile)  // 新文件=空会话，已存在=全量重放续跑（无需显式 fs 探测）
  const sessionId = log.state.sessionId ?? input.sessionId  // 续跑用历史 sessionId（防串 session 校验）
  if (log.snapshot().length === 0) {
    await log.append({...session/created, seq:1})   // 仅新会话 append created
  }
  await log.append({...message/user, seq: log.snapshot().length+1})  // 每轮都 append user（seq 续历史末尾）
  // scheduler 跑 request→tool-dispatch 循环（tool 结果进同一 log，fold 态含历史）
  ...
}
```

- **会话身份 = logFile**。调用方传同一路径即续跑。
- 实现注：直接用 `EventLog.restore`——它对不存在文件返回空会话（loadEvents ENOENT→[]），与 fs 探测 + create 语义等价且更简（无 TOCTOU），故不引入 restoreOrCreate helper。
- `restoreOrCreate`：fs 探测文件存在性 → EventLog.restore 或 create。EventLog 无内置探测——runner 加 helper（或 EventLog 加 `open` 方法二选一）。
- append user 前 seq 用 `log.snapshot().length + 1`（既有逻辑已对，因 restore 后 length=历史数）。
- **created 只在新会话 append**（snapshot 空时）。

### 2. runner 续跑后 reply

reply 仍取 fold 态最后 assistant 文本（多轮后 = 本轮最终答案，因本轮 assistant 在最后）。现有 lastAssistantText 兼容。

### 3. CLI `daluo chat`

新增 chat 子命令：readline 循环。
```
daluo chat                # 新会话
daluo chat --resume <log> # 续跑指定会话
```
- 每轮：读用户输入 → AgentRunner.run({ logFile: 当前会话路径, ... }) → 打印 reply。
- sessionId/logFile：chat 启动时定（新会话生成时间戳 id；resume 用给的路径）。
- 退出：Ctrl-D / "exit" / "quit"。
- **长会话自愈（autoCompact）**：chat 每轮传给 AgentRunner `autoCompact: { maxMessages: 40, keepMessages: 8 }`——约 15 轮后折叠旧历史为摘要，LLM 上下文有界（见 spec/compaction.md）。

### 4. run 与 chat 共用 runner

两者只差 CLI 循环；核心续跑逻辑全在 runner.run 的 restore-or-create。

## Testing Decisions

- **测什么**：续跑逻辑（restore-or-create、created 不重复、seq 续、多轮上下文）。
- **好测试的样子**：①run 新 logFile → created+user 都有；②同 logFile 再 run → created 不重复、只有新 user + assistant，seq 续；③第二轮 LLM 收到第一轮历史（mock LLM 断言第二轮 messages 含第一轮内容）；④chatLoop 主循环（ask 注入 mock 两行 → 同 log 续跑两轮 + 输出；空行跳过/exit 退出）。chatLoop 与 readline 解耦（ask 注入），主循环纯逻辑可测，readline I/O 壳不测时序。
- **在哪测**：`packages/core/test/agent/continue.test.ts`（①-③）+ `packages/cli/test/chat.test.ts`（④）。
- **seam 确认**：只测 AgentRunner.run 的续跑语义 + CLI chat 的 readline 循环（mock 输入）。

## Out of Scope

- 会话列表/管理（CLI 后续）。
- 上下文裁剪/压缩（长会话，后续 compaction）。
- 并发会话锁。

## Further Notes

- **fold 态即记忆**：多轮 LLM 上下文来自 foldToLlmMessages（含全部历史 user/assistant/tool result）——无额外记忆层，符合三原则①。
- run 与 chat 的区别仅是 CLI 是否循环——runner 层续跑能力单一来源。

## 演进（B2 流式渲染基础，commit 见 TODO）

- request step 支持流式路径：`ctx.useStream` → completeStream 逐块聚合 + `onAssistantText` 实时外发 assistant 文本增量；
  返回同形 LlmResponse（含 tool_calls 聚合），事件落盘与非流式一致（测试证明无碎片）。
- runner RunInput.stream / onAssistantText；chatLoop stream/writeDelta；`daluo chat --stream` 开启流式实时打印。
- 范围说明：这是「流式渲染真实工作（消费 completeStream）」的基础闭环；完整 TUI 交互面板（布局/历史回卷/滚动）**②排低**（产品换壳）。

> **续跑的会话寻址**：裸文件名先补 `<cwd>/.daluo/sessions/`；**跨 worktree / 跨项目**的扩展见
> `spec/workspace-worktree.md` 的「演进：跨 worktree 的会话寻址」（`G3-20`，实现落 `packages/cli/src/resume.ts`）。
