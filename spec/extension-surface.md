# 扩展面显式二分：事件只读观察 vs 决策点可改执行

> 状态：**accepted（本片）**。`G9-16`（来源 `H#30`、`H§2.1#1`）。
> 一句话：扩展 agent 只有**两个**面，且**是两个不同的面** —— 想「**看**」用事件（只读，改不动任何东西）；
> 想「**改**」用决策点（`ctx.waterfall`，改值 / 短路）。**没有第三个面**，也不许把两个面混起来。

## Problem Statement

插件 / 嵌入方要接进 agent，诉求只有两类：**看见发生了什么** 与 **改变将要发生什么**。
两类此前各有载体（① 事件流：`EventLog.snapshot()` / `onAppend` / `AgentSession.subscribe` / SSE；
② 决策点：`packages/core/src/hooks/decision-points.ts` 的 5 个 cordis waterfall 点），
但**「这是两个不相交的面」这件事既没有被显式声明、也没有判据钉住**。

后果不是理论上的：**「只读观察」此前只是编译期的 `readonly`**。本片 mutation probe 实测——

```
观察者拿到的是日志内部那个对象？ true          （onAppend 与 snapshot()[i] 同引用）
观察者改 ts 之后，日志内部第 1 条 ts： HACKED-BY-OBSERVER
观察者还能往 snapshot() 返回的数组里 push：长度 1 → 2
```

即：观察者（无论恶意还是误用）**能把内存日志真相改掉**，而磁盘上仍是原值 ⇒ **内存 / 磁盘静默分叉**——
正是 `session/event-log.ts:20-26` 那条注释专门为防的事（「文件被外部删除/替换后继续 append」的同型教训）。
一个「只读」的面**改得动它本该只能读的东西**，那么这个二分就不成立；本片把它**显式化并钉住**。

## 参考语义（逐条带出处）

**观察面（只读）——本仓**

- `EventLog.snapshot()`（`packages/core/src/session/event-log.ts:113`，实现体 `:114`「全量事件只读视图」）。
- `EventLog` 的 `onAppend` 接缝（`session/event-log.ts:44` 字段；触发点 `:156`，在**落盘 + fold 之后**）。
- `AgentSession.subscribe(listener)`（`session/agent-session.ts:61`；扇出 `:78`，订阅者抛错被隔离在 try/catch 内）。
- `RunInput.onEvent`（`agent/runner.ts:319`）→ 接到 `EventLog` 的 `onAppend`（`agent/runner.ts:496`）——
  所以「run 的实时事件流」与「日志外发」是**同一条**，不存在第二套编码器。
- SSE（`packages/server/src/events.ts`）：第三条只读通道，**读文件**（本就不共享内存对象），故本片不动它。

**执行面（可改）——本仓**

- `packages/core/src/hooks/decision-points.ts` 的 5 个决策点（augmentation `:71-84`）：
  `before/request`（改请求）/ `tools/pre-execute`（allow·deny·ask·complete）/ `tools/execute`（around）
  / `tools/post-execute`（accept·block）/ `on/error`（propagate·handled）。
- 语义契约在 `spec/decision-points.md`：**改值靠 `return`（不是 `next(传入)`）**（`spec/decision-points.md:22`）、
  `throw` 短路；且「拦截是运行态，**不落事件日志**（决策点不是会话真相）」（`spec/decision-points.md:94`）。

**上游对照 / 同族先例**

- `H§2.1#1`：天枢把扩展做成统一的 `Plugin` 接口，但要求**只读订阅**与**可改 hook** 显式分开 —— 本片即这一条。
- 本仓已有「交给下游的东西冻结」的手法：`packages/core/src/agent/to-llm.ts:16-28`（连 `content` 数组与每个
  part 一起冻）与 `:147`（`Object.freeze(out.map(freezeMessage))`）—— 本片沿用同一手法，只是改在**入口**。

**本片立的不变式**

1. **观察面不得改变任何行为**：观察者（无论谁、无论怎么用）都改不动控制流、也改不动日志；
2. **执行面是唯一可变缝**：要改执行，只能经 `ctx.waterfall` 决策点；
3. 两个面**不共享可变状态**。

## Solution

**只改入口，不加新概念。** 二分不需要新 API —— 需要的是让「只读」在**运行时**也成立。

1. **事件进日志即冻结**（`session/event-log.ts`）：两条入口各一处——
   - `append`：`this.events.push(deepFreeze(event))`（原 `this.events.push(event)`）；
   - `restore`：`new EventLog(file, events.map(deepFreeze), …)`（原 `events`）。
   冻结**就地、深、幂等**，所以 `onAppend` 交给订阅者的那条、`snapshot()` 里那条、以及 fold 之后
   `state` 共享到的那份**子对象**，全都不再可改。**进日志即真相**：调用方 append 之后自己也改不动了。
2. **`snapshot()` 不再交出内部数组**：`return Object.freeze([...this.events])`（原 `return this.events`）——
   「只读视图」从此是**运行时的**只读（此前 `readonly` 只是编译期标注，`push` 照样成功）。
3. **不改执行面**：决策点仍是唯一可变缝（`ctx.waterfall`），本片不动它，只在判据里做**对照**证明它确实可改。

**零位移自证**：`event-log.ts` 被 8 处按行号引用（`spec/embedding-sdk.md:17/61/63/68/80/149`、
`spec/agent-parity.md:118`、`spec/cli-structured-output.md:35/92`），且 `spec/decision-points.md` 被
`docs/` 站 HTML 按行号引用（**docs 站行号版本绑定，一个字都不能改**）⇒ 本片对 `event-log.ts` 的三处改动**全部
是行内替换**（`git diff -U0` 里 hunk 一律 `-N +N`，1 换 1），`deepFreeze` 声明**追加在文件末尾**（hunk 为
`-197,0 +198,18`，纯插入 ⇒ 不前移任何行；函数声明提升 ⇒ 前面的调用点照常解析）。验收 = `git diff --stat`
为 `22 insertions(+), 4 deletions(-)`（22 = 4 处行内改写 + 18 行末尾追加），且 8 处被引用行号的内容**逐条未变**。

## 边界

- **冻结的是「事件」，不是「运行态」**：`EventLog.state`（fold 投影，`:108`）**不冻结** —— 它每次 append 整体
  重算（`current = foldEvent(current, event)`），逐次深冻是 O(状态) × O(append) ⇒ O(n²)，与「运行态可丢弃」
  的定位也不符。本片只保证**事件观察面**只读（那是 `H#30` 说的「事件」）。**如实记**：直接改 `log.state.*`
  仍能改坏本轮运行态，但那不是扩展面（扩展面没有把 state 递出去）。
- **深**冻结，不是浅冻结：事件是嵌套结构（`payload.parts[]`…），只冻顶层等于只读契约只兑现一半
  （实测那条 `HACKED-BY-OBSERVER` 改的就是顶层；但改深层同样致命）。
- **快照是拷贝**：`snapshot()` 每次返回**新数组**（元素仍是同一批已冻结对象）⇒ 调用方不再持有内部数组，
  但也**不要指望「先前拿到的快照会跟着长」**（append-only 语义下这本来就不该成立）。
- **不新增导出**：`deepFreeze` 是模块私有函数 ⇒ `api-surface.json` 快照**不变**（仍 366）。

## Testing Decisions

判据钉在**真被消费的那份数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真事件日志，**不手写事件、不绕过
dispatch**。新文件 `packages/core/test/session/extension-surface.test.ts`，★ 标最关键的那几条：

- ★ **观察者改不动日志（顶层 + 深层 + 数组元素）**：`onAppend` 里改 `ts` / 改 `payload` 深层字段 ⇒ 抛
  （`Object.freeze` 在 ESM 严格模式下是 `TypeError`），且 `snapshot()` 里那条不变。
- ★ **`snapshot()` 不是内部数组**：`push` ⇒ 抛；`snapshot().length` 不变。
- ★ **`restore` 出来的日志同样只读**（磁盘 -> 内存这条入口也走同一机制，不能只有 `append` 那条）。
- ★ **订阅者改事件 / 抛错都不影响 run**：真跑一轮，订阅者里改事件（抛）⇒ `run` 正常返回、日志逐条完整 ——
  「观察面不得改变任何行为」的端到端形态。
- ★ **对照：决策点确实可改执行**（证明二分不是「两边都不可改」）：`before/request` listener 改 `model`
  ⇒ 真跑一轮，`LlmClient` 收到的请求里 `model` 是改后的值。
- **结构闸：日志面只有「追加 + 读」**：`EventLog.prototype` 的方法集合 = `{nextSeq, state, snapshot, append}`
  —— 显式二分的地基（**没有**任何「改历史 / 删历史」的动词）。
- **回归护栏**：`append` 之后 `snapshot()` 立刻见到（换成拷贝不许改语义）；`onAppend` 仍只在**成功之后**触发
  （被拒收的那条不进流）。

## Out of Scope

- **`EventLog.state` 的冻结**：见上「边界」（O(n²) 代价 + 定位不符）。
- **SSE / CLI 只读通道**：它们读文件或断言输入，不共享内存对象面，本片不碰。
- **执行面的扩充**（新决策点、新 hook）：`spec/decision-points.md` 的射程。
- **`dispose` / 登记表回收**：`spec/embedding-sdk.md` 的 Out of Scope。
- **冻结带来的性能调优**（如结构性共享 / COW）：事件体量与 append 的落盘代价相比可忽略，等有真读数再说。

## 演进

- **2026-10-08（本片）**：`G9-16` 落地 —— 新增 `spec/extension-surface.md`（本文件）；
  `session/event-log.ts` 三处行内改动 + 末尾私有 `deepFreeze`；新判据
  `packages/core/test/session/extension-surface.test.ts`。**策展面 / `api-surface.json` 不变**（无新导出）。
  `spec/embedding-sdk.md` 的 Out of Scope 更正：`G9-16`（以及上一片已落的 `G9-17`）从「不做」改为**指路已落**。
