# parallel-tools.md 的演进记录（2026-11 从 `spec/parallel-tools.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进：批并发上限（2026-09-14）


**动机**：v1「全并发」没有上限——模型一次吐 30 个 `bash`/`edit` 调用，`tool-dispatch.ts:221` 的
`Promise.all` 就真的同时起 30 个进程/写操作。跨项目实读：claudecode 上限 **10**
（`CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`，`services/tools/toolOrchestration.ts:8-11`）、
dsh `DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10`（`core/agent-loop/src/constants.ts:6`）、
sirius-base `maxParallelToolCalls ?? 4`（`loop/agent.ts:321`）——三家都设了上限。

**决策**：

- `tool-dispatch` 的执行段改为**有界并发**：`DEFAULT_MAX_PARALLEL_TOOLS = 10`（对齐 claudecode/dsh），
  经 `createToolDispatchStep({ maxConcurrency })` 可调；非法值（<1/非整数）构造时 fail loud。
- **仍然保序**：用带下标的并发池（`mapWithConcurrency`）而非「切片 + Promise.all」——结果数组按 **calls 顺序**
  回填，append 仍按序 seq 连续（事件日志真相约束不变）。
- **语义不变**：仍是「批内所有 call 都可能并发」（不做读写分区，见 Out of Scope）；
  上限只约束**同时在跑的数量**，不改变「谁跟谁能并行」。
- 上限只挂在 step（agent 循环路径）；MCP server 的 `tools/call` 是单发，不经此步，不受影响。

**Testing 判据**：`mapWithConcurrency` 纯逻辑（保序、上限生效、limit>len 不炸、空集）；
`tool-dispatch` 集成（一批 N 个工具实测并发峰值 ≤ limit 且结果顺序 = calls 顺序）；
**变异验证**：把上限去掉（limit=∞）→ 并发峰值用例转红。

## 演进：批边界落日志（2026-10-14，`G8-33`）


**缺口**：本片实现的是「**执行并行 + append 串行**」——而这恰好带来一个事后无法回答的问题：
`mapWithConcurrency` 的**分组只活在内存里**，`tool/result` 是执行完**串行** append 的 ⇒
「**哪些调用是一起跑的**」谁也答不上来（`daluo log` 里只有一串结果，看不出并发结构）。

**落法**：一批并发调用跑完，append **一条** `tool/batch`（`spec/session-event.md` 的事件）：

```
{ type: 'tool/batch', ignorable: true, toolCallIds: [...], startedAt: '...', ok: N, failed: M }
```

三条口径：

1. **一条就够**（低基数）：它记的是「调度事实」，不是进度流 —— 进度回调（`onToolCall`）
   **有意不入日志**（那是高频直播类，上游 ZCode 也把它分到「只进 live 投影、不落盘」那一档）。
2. **能力无关**：与模型/路由无关，只描述「这批是什么、什么时候开跑、成了几个」。
   与各 `tool/result` 的 `ts` 一起看，就能分辨**真并发**（结果 ts 挨着 `startedAt`）与**排着跑**。
3. **不进投影**（`fold` no-op，`ignorable: true`）：模型看不见它，也不该看见 —— 它是**给事后的人**看的
   （`daluo log` 逐条列；Web 流的渲染器**显式申明不画**，理由：逐批一条会把对话挤满）。

**判据**（`core/test/agent/parallel-tools.test.ts` +1）：一次两调用的批次 ⇒ **恰好一条** `tool/batch`、
`toolCallIds` 与调用序一致、`ok=2` / `failed=0`、`ignorable` 为真、`startedAt` 可解析、
**投影里不含它**。**变异 1/1 真红**（去掉 append ⇒ 判据红）。
