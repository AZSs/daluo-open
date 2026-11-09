# 因果树投影（trace tree：事件流 → run 树，`daluo log --tree`）

> 状态：**accepted（2026-11-09 落地：`buildTraceTree` + `daluo log --tree`）**。
> 实现落 `packages/core/src/session/trace-tree.ts`（纯函数投影）+ `packages/cli/src/log-tree.ts`（真消费方；
> 单独一个文件是因为损坏策略注册表以文件为粒度——树走全量读、`log.ts` 走尾部窗口读，两种策略要各自登记）。
> 契约底座：`spec/jsonl-store.md`（事件流格式）、`spec/trajectory.md` 所在的 `trajectory.ts`（同源事件、另一种投影）、
> `spec/session-log-inspect.md`（`daluo log` 的读法纪律）、`G8-01`（不导出遥测）。

## Problem Statement

会话的唯一真相是 append-only 的事件流。它能回答「发生了什么」，但**回答不了「谁是谁派出去的」**：
一条 `subagent/report` 属于哪个 run？这一批 `tool/result` 是一起跑的还是排着跑的？哪个 workflow node 挂了？

此前只有一条路：`daluo log` 逐行读 `seq`，人脑在几百行里对位。这不是「呈现不好看」，而是**事实流里
没有可以直接消费的因果结构**——`trajectory.ts` 给了**二维**呈现（回合 × 步 × 格，含正文摘要），它是给
眼睛看的；没有一个**给机器用的父子结构**（父子、时长、状态、证据等级）。

两件容易被混为一谈的事，本片明确分开：

1. **要不要上报遥测** —— `G8-01` 的结论是「不导出」（加 OTLP = 第二真相源）。这条不变，本片**不导出、不采样、不上报**。
2. **事件流能不能重建因果** —— 这是**数据完整性**问题，与出口无关。不导出不等于不记录、不等于重建不出来。

**留的是扩展口，不是出口**：将来真要接 OTel/Jaeger，写一个 adapter 消费本文件的结构即可，事件契约一个字不用动。

## 参考语义（实测优先于推测）

本片的核心判断是「**当前数据够不够重建归属**」，所以先量，再决定要不要动 schema。

**实测（2026-11-09，138 个真实会话 / 5206 事件 / 270 run）**：

- `tool/batch` 的归属 833/833 可判（批次事件自带 `toolCallIds`，结果按 `toolCallId` 配对）；
- **跨 run 存活的后台子代理：0 例**（子代理都在派它的那个 run 内 start→report/verdict 闭合）；
- **run 之外的编排事件：0 例**（`workflow/start|end`、`subagent/start` 都落在某个 run 之内）。

⇒ **当前数据足以按 `seq` 顺序重建归属**，本片**不加任何事件字段**（`schema.ts` 一字未改）。

判据口径（全部来自既有事件，无新事实）：

| 树节点 | 起点事件 | 闭合事件（不猜） |
| --- | --- | --- |
| `run` | `message/user`（真实用户消息；`[system 纠正]` 注入**不开**新 run，同 `trajectory.ts` 的 `CORRECTION_PREFIX`） | 下一个真实 user 消息**之前**的最后一条事件 |
| `tool-batch` | `tool/batch` | **自闭合**（`ok`/`failed` 计数就在它身上；它写在结果之后，没有后续收尾事件） |
| `tool-call` | 批次内的 `toolCallIds`（名字取自 assistant 的 `tool-call` 块） | 对应的 `tool/result`（`output` 里带 `error` = 失败，与 `tool-dispatch.ts` 的 `toolResultFailed` 同口径） |
| `subagent` | `subagent/start` | `subagent/report`；**验证者**用 `verify/verdict`（跨字段配对：`start.subagentId` ↔ `verdict.verifierId`） |
| `workflow` | `workflow/start`（含 `nodes`） | `workflow/end`（`completed`/`skipped` 都算 ok，只有 `failed` 算失败） |
| `workflow-node` | `workflow/start` 的 `nodes` | `workflow/end` 的 `results` |

## Solution

### 1. 纯函数投影

```ts
export type TraceEvidence = 'data' | 'seq'   // data = 事件自带 parentSeq；seq = 按 append 顺序推断
export type TraceStatus = 'ok' | 'failed' | 'unfinished' | 'inconclusive'
export type TraceSpanKind = 'run' | 'tool-batch' | 'tool-call' | 'subagent' | 'workflow' | 'workflow-node'

export interface TraceSpan {
  kind: TraceSpanKind
  name: string
  fromSeq: number
  toSeq: number
  startedAt?: string
  endedAt?: string
  durationMs?: number       // 实测不到就不出现（不拿 0 冒充）
  status: TraceStatus
  evidence: TraceEvidence
  parentSeq?: number        // 只在 evidence === 'data' 时出现
  attrs?: Record<string, string | number | boolean>
  children: TraceSpan[]
  note?: string             // 未闭合的人话原因（CLI 直接印）
}

export function buildTraceTree(events: readonly SessionEvent[]): { runs: TraceSpan[]; preamble: TraceSpan[] }
```

三个纪律：

- **纯函数**：零外部依赖、不碰日志、不写盘、不改动输入（同输入两次深比较相等）。
- **不猜闭合**：没有收尾事件的 span 标 `unfinished`，不拿「下一条同类事件」当收尾。
- **父的覆盖范围包含子**：子事件可能在父之后落盘（实测 `tool/batch` 写在 `tool/result` 之前），
  故递归把父的 `toSeq` 扩到子；**只扩 `toSeq`**，不动 `endedAt`/`durationMs`（那两个是事件自报实测值）。

### 2. 证据分级：留口的具体形态

每条边带 `evidence`：

- `'seq'`（当前**全部**如此）：只能按 append 顺序推断；
- `'data'`：事件自带 `parentSeq`（可选字段，老日志没有 ⇒ 零迁移）。

投影代码**已经读它**：`声明父(e)` 取到就认，`evidence` 自动从 `seq` 翻成 `data`，**消费方一个字都不用改**。

**触发补 `parentSeq` 的条件**（写死在这里，避免以后靠记忆）：出现**顺序推断会错**的情形，例如
「跨 run 存活的后台子代理」「run 之外发起的编排」「同一 session 内并发写两批事件」。届时在对应事件
上加 `parentSeq: z.number().int().optional()` 即可；在那之前加字段等于给零需求造迁移。

### 3. 真消费方：`daluo log --tree`

与 `--repairs` / `--export` 同档（本地只读、不需要 LLM 凭证），四者**语义互斥**（静默取其一 = 脚本
拿到「不是它要的那段」却无从察觉）：

```
daluo log --tree                 当前目录最近活动会话的因果树
daluo log s-1759...jsonl --tree  指定会话
```

输出形态（每级缩进两空格，行尾 `← …` 只给未闭合原因）：

```
trace.jsonl  ·  11 条事件
1 个 run  ·  归属证据：seq（事件未带 parentSeq，按 append 顺序推断）  ·  未收尾 1 个
run  #2→#11  ok  做点事
  tool-batch  #4→#6  failed  2.0s  2 个调用  ok=1 failed=1
    tool-call  #4→#5  ok  3.0s  bash
    tool-call  #4→#6  failed  4.0s  grep
  subagent  #7→#8  ok  1.0s  verify-a  task=验证一件事
  subagent  #9→#9  unfinished  sa-open  task=没等到报告的子代理  ← 日志里没有对应的 subagent/report（或 verify/verdict）
  workflow  #10→#11  failed  1.0s  wf1  nodes=2 edges=0
    workflow-node  #10→#11  ok  n1  task=第一步
    workflow-node  #10→#11  failed  n2  task=第二步
```

- **表头必须说清归属证据**：把「这是推断出来的父子关系」藏在实现里，等于让读的人以为日志里真的记了
  父子——本仓不允许这种默认。
- **读法**：树走**全量** `loadEvents`（不是 `readTailEvents`）——一个 run 从它的 user 消息起到下一个
  user 消息之前为止，裁掉头部那条就等于换了根。
- **时长**：调用 span 的起点取批次的 `startedAt`（批次事件写在执行之后，用它的 `ts` 当起点会算出 0ms
  ——「测不到」被显示成「0ms」是本仓禁止的伪装）。
- **属性值在渲染时截断到 60 字**：子代理的 `task` 常有整段判据，不截断会把树压成散文；**结构里仍是原文**
  （渲染不改事实）。

## 边界（如实记，都是「不做」而非「没想到」）

1. **不导出、不上报、不采样**：`G8-01` 不变。本片交付的是**结构**，不是出口。
2. **不做跨会话因果**：子代理自己的日志在 `SUBAGENTS_DIR`（`join(tmpdir(), 'daluo-subagents')`，
   进程死即灭）。会话文件是因果的根，跨文件的父子不在本片的「一个会话一棵树」之内。
3. **不替代 `trajectory.ts`**：轨迹是二维呈现（回合 × 步 × 格 + 正文摘要），树是机器用的父子结构。
   同一份事件、两种投影，互不引用语义——**不合并**，合并会让「终端要不要好看」污染「因果准不准」。
4. **不改 schema**：见「证据分级」的触发条件。当前实测下加字段是给零需求造迁移。
5. **不做 UI 图 / 甘特图**：Web 侧要画时消费本结构即可；本片只到「终端能读、机器能算」。
6. **不重放、不复现**：树是投影，不是执行器（重放在 `spec/agent-runner.md` / `replay.ts` 一侧）。

## Testing Decisions

- **测什么**：`buildTraceTree` 的投影语义（纯事件数组，无 fs）；`runLogCommand(['log', '--tree'])` 的
  真消费方语义（真 `EventLog` 写出的日志 → 真命令 → 真输出/退出码）。
- **好测试的样子**（★ = 最关键）：
  1. ★ **run 边界**：真实 user 消息开新 run；`[system 纠正]` 注入不开新 run；第一个 user 之前的编排事件进 `preamble`；
  2. ★ **批次自闭合**：批次没有后续「收尾事件」也不许标 `unfinished`（第一版就这么错过：把 `tool/batch`
     放进「待闭合」表，收尾循环把它全标成 unfinished）；
  3. ★ **父覆盖包含子**：批次 `toSeq` ≥ 其调用的结果 seq；调用起点取批次 `startedAt`（起点错了 `durationMs` 会变成 0）；
  4. ★ **跨字段配对**：验证者由 `verify/verdict`（`verifierId`）收尾，不是 `subagent/report`；没有收尾的保持
     `unfinished` 且带人话原因，表头报「未收尾 N 个」；
  5. ★ **证据分级**：当前全部 `seq`；给事件注入 `parentSeq` 后同一次投影自动变 `data`（消费方零改动）；
  6. **工作流**：`skipped` 不算失败；没有 `workflow/end` ⇒ workflow 与它的 node 全 `unfinished`；
  7. **纪律自证**：纯函数（两次深比较相等 + 输入未被改动）；无关事件（`context/report`、流式分片）不进树，
     但不影响 run 的 `seq` 覆盖；
  8. **CLI**：`--tree` 与 `--lines` / `--repairs` / `--export` 互斥（退出码 42）；日志损坏 ⇒ 退出码 4。
- **在哪测**：`packages/core/test/session/trace-tree.test.ts`（14 例）、`packages/cli/test/log-tree.test.ts`（7 例）。

## Out of Scope

- OTel / Jaeger / 任何导出 adapter（`G8-01`）；本片只留结构。
- `parentSeq` 等 schema 字段（触发条件见上）。
- 跨会话 / 跨进程因果（边界 2）。
- 树的 UI 呈现（边界 5）、重放（边界 6）。

## 演进

- **2026-11-09（本片）**：`buildTraceTree`（纯投影）+ `daluo log --tree`（真消费方）落地。核心判断是
  「先量后改」：138 会话实测证明 `seq` 顺序足以重建归属 ⇒ 本片**零 schema 改动**，用 `evidence` 分级
  把「哪些边是推断的」摆在表面，并为将来补 `parentSeq` 留好自动升级的缝。
