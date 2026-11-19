# 可嵌入的最小面：会话工厂 + 内存 session + 事件订阅（`G9-14`）

> 状态：**accepted（2026-10-08）**。roadmap 工作流⑦「产品壳与集成」首批最后一条。
> 完成判据（roadmap ⑦）：**能被脚本、CI、IDE、SDK 稳定消费** —— 前三条（`G9-03` 退出码 / `G9-02` 结构化输出 /
> `G9-06` stdout 卫生）管的是「**进程外**消费」；本条管的是「**进程内**消费」：让别人能把这个 agent
> 当库装进去，而不是当子进程驱动。

## Problem Statement

`spec/sdk-surface.md`（2026-09-13 accepted）已经解决了**契约**那一半：`@daluo/core` 是策展入口、
`@daluo/core/internal` 是内部面，`build:sdk` / `verify:sdk` 把编译产物与「仓库外 consumer 真装真 import」
也做了。**但「能 import」不等于「能用」** —— 实测（2026-10-08）今天的嵌入方要跑起一个会话，得自己：

1. `new AgentRunner()`（`packages/core/src/agent/runner.ts:468`）；
2. 自己造 `RunInput`：`prompt` / `sessionId` / **`logFile`（必填，`runner.ts:92`）** / `llm` / `decision`（cordis `Context`）；
3. 自己决定日志去哪 —— 而**只有一条路**：`logFile` 是个**文件路径**，`EventLog.restore(file)` 会真的去读盘
   （`packages/core/src/session/event-log.ts:79`），`AgentRunner.run` 还会先 `claimWriterLock(input.logFile)`
   （`runner.ts:480`）在盘上落一把写者锁。

**缺口三条**（勘察实测，全仓 `inMemory` / `in-memory` **0 命中**）：

| # | 缺什么 | 现状 |
|---|---|---|
| 1 | **内存 session** | 跑一个会话**必须先有盘上路径**。想「不落盘跑一轮」（测试、嵌入式、试跑）只能拿 `mkdtemp` 造临时目录绕，而且绕不干净（写者锁、日志文件都真的落盘了） |
| 2 | **会话级订阅** | 事件订阅只能挂在**单次 run** 的 `RunInput.onEvent` 上（`G9-02` 落的接缝）；没有一个「会话对象」让你订一次、跨多次 run 收事件 |
| 3 | **工厂** | 没有 `createAgentSession(...)`。上面第 2 步那份 `RunInput` 是**每个嵌入方各写一遍**的样板 |

**为什么这不是"锦上添花"**：上游把这条列为**可嵌入形态的关键开关**（出处 1/2/3）——
「in-memory session 是测试与嵌入式用的关键开关，**让它成为工厂的一等选项而非 hack**」。
daluo 的测试今天一律走 `mkdtemp`（`packages/core/test/agent/workflow.test.ts:2`），
说明这个 hack 已经在被广泛使用；把它升成一等选项，是**把已有的绕法收进契约**。

## 参考语义（逐条带出处）

| # | 出处 | 事实 |
|---|---|---|
| 1 | `.scratch/agent-gap-research/H-pi-wave-spica-vega.md:335` | 条目原文 `H#28`：**SDK 工厂 + 内存 session + 事件订阅（可嵌入的最小面）** |
| 2 | 同上 `:336` | 上游形态（pi）：`createAgentSession(...)` + `SessionManager.inMemory()` + `session.subscribe(...)` —— **三行跑起来**；工厂选项含 cwd / agentDir / modelRuntime / tools allowlist / noTools 模式（`pi/packages/coding-agent/src/core/sdk.ts:31`） |
| 3 | 同上 `:337` | 为什么值得迁移：**「in-memory session」是测试与嵌入式用的关键开关 —— 让它成为工厂的一等选项而非 hack** |
| 4 | 同上 `:381` | 9 家横向的「嵌入形态」一栏：pi 的差异化正是**传输抽象分层 + in-memory session 工厂 + 会话树分支摘要 + hook 面**（后三件各是 `G9-15`/`G9-17`/`G9-16`） |
| 5 | `.scratch/agent-gap-research/J-master-inventory.md:494` | `TODO.md` 条目 `G9-14` 的原始登记：**现状：有（浅）D 无 SDK** |
| 6 | `.scratch/agent-gap-research/C-competitors.md:66` | claude code 的 Agent SDK「暴露与 CLI 相同的工具、agent loop 与上下文管理，含 sessions（可 resume/fork）」⇒ **「同名能力可分两种消费方式」是这一档的公共形态**，daluo 的进程外那半已由 `G9-02`/`G9-03`/`G9-06`/`G9-10` 补齐，进程内这半是本条 |

## Solution

**两块，都尽量小；核心纪律是「不复制装配、不动 `RunInput`」。**

### 一、内存 session：把「日志引用」变成一等概念

`packages/core/src/session/log-ref.ts`（新）定义**会话日志引用** —— 一个字符串，要么是文件路径，
要么是**内存标签**：

```
MEMORY_LOG_PREFIX = 'memory:'          // 标签形如 memory:s-1759900000000
isMemoryLogRef(file): boolean          // 前缀之后还得有 id：'memory' / 'memory-s1.jsonl' 是普通文件名
memoryLogRef(id): string
```

标签被**三处**消费（只有这三处；`append` 也在内，因为「落盘」那一步就在它里面）：

- `EventLog.restore(file, opts)`（`session/event-log.ts:79`，分派在 `:92`）：`file` 是内存标签 ⇒
  登记过就返回**那一份**，否则 `EventLog.createInMemory(file, opts)`；
- `EventLog.append(event)`（`session/event-log.ts:151`）：内存档**跳过** `appendEvent`（不落盘、无磁盘身份）；
  其余三道校验与 fold 投影**一字不改**；
- `claimWriterLock(file)`（`session/writer-lock.ts:27`）：内存标签 ⇒ 返回 no-op 释放函数
  （内存日志没有跨进程写者，锁的意义为零）。

`EventLog.createInMemory(label, opts)`（`session/event-log.ts` 类末尾，**追加**）：
**同一份 `EventLog`，只换存储** ——

`label` **必须是内存标签**（`memory:` 前缀 + id），否则抛（2026-11-14，issue #14）：裸字符串会被当成
**文件路径**，于是这个函数名里写着 InMemory 的东西会在当前工作目录悄悄落一个文件；而且那类实例没有
磁盘身份（`identity` 为 `undefined`），并发 append 还会写进**重复 seq**。issue #14 的探针正是踩了这一条
——`createInMemory('probe-concurrent')` 打的是文件分支，见 `event-log-history.md` 的同日演进节。

| 性质 | 文件日志 | 内存日志 |
|---|---|---|
| runtime schema 校验（`SessionEvent.safeParse`） | 有 | **同一份**（同一行代码） |
| seq 单调 / sessionId 一致 / 孤儿 `tool/result` 拒收 | 有 | **同一份** |
| fold 投影（`foldEvent`） | 有 | **同一份** |
| `onAppend` 外发（`G9-02` 流接缝） | 有 | **同一份** |
| 落盘 + 磁盘身份校验（`fileIdentity` / `repairTornTail`） | 有 | **no-op**（只此一处不同） |

内存会话没有磁盘这份「共同真相」，所以「同一份会话」由一张**进程内登记表**指认：
`EventLog.adoptInMemoryLog(label, log)`（`session/event-log.ts:194`）认领它，
之后 `restore(标签)` 都返回**同一个实例** —— 这正是「同一 `AgentSession` 跨多次 run 共享 seq、
订阅者跨 run 都收得到」的机制（工厂每次 `run()` 前认领一次，见下）。

⇒ **`RunInput` / `RunOutput` / `AgentRunner` 一个字都不改**：`logFile` 仍是 `string`，内存会话只是
「那个字符串是标签」。**关键收益：零位移** —— `packages/core/src/agent/runner.ts` 的 `git diff` **为空**，
故全仓所有 `runner.ts:<行号>` 引用必然仍然有效。`event-log.ts` 只在三处加行（import +1、`restore` 分派 +2、
`append` 跳落盘 +1），`:17` 之后的引用分别后移 1 / 3 / 4 行，已逐条校正
（`spec/agent-parity.md` / `spec/cli-structured-output.md` / `agent/request-invariant.ts`）；
`docs/` 站的引用按**页面自己声明的基准 commit** 核对（`scripts/check-docs-site.ts` 的 `sourceLines`），
不受工作树位移影响，故一个字都不改。

### 二、工厂 + 会话对象

`packages/core/src/session/agent-session.ts`（新）：

```ts
export interface CreateAgentSessionOptions {
  logFile?: string        // 省略 ⇒ 内存会话（memoryLogRef(sessionId)）；给了 ⇒ 文件会话（可续跑）
  sessionId?: string      // 省略 ⇒ 自动生成（s-<uuid>）
  cwd?: string            // 起始工作目录 = 边界根；缺省 process.cwd()（2026-11-10 加，见下）
  llm: LlmClient
  decision: Context       // cordis Context（装配见下「不复制装配」）
  tools?: readonly Tool[]
  run?: Omit<RunInput, 'prompt' | 'sessionId' | 'logFile' | 'llm' | 'decision' | 'tools' | 'onEvent'>
}

export interface AgentSession {
  readonly sessionId: string
  readonly logFile: string
  readonly cwd: string    // 起始工作目录（同上，运行中切目录不改本值）
  run(prompt: string, opts?: SessionRunOptions): Promise<RunOutput>
  /** 订「本次进程新写入」的会话事件（跨多次 run）；回退订函数。 */
  subscribe(listener: (event: SessionEvent) => void): () => void
}

export function createAgentSession(opts: CreateAgentSessionOptions): AgentSession
```

`cwd`（2026-11-10）：一个值，三处同源（工厂选项 → `AgentSession.cwd` → 每次 `run()` 的 `env.cwd`）。
`env.cwd` 在 runner 里有 10+ 个消费点（git 事实、workflow 注册表、技能发现、子代理隔离工作树、权限
边界根、系统提示词「工作目录」行…），宿主漏传一次就有一半能力悄悄跑在 `process.cwd()` 上。收进工厂
之后，宿主只需知道一件事；`createWorkflowRegistry({ cwd: session.cwd })` 与它无从漂开。
细节与判据见 `spec/workflow.md` 演进节的「cwd 口径」。

- `run()` = `new AgentRunner().run({ prompt, sessionId, logFile, llm, decision, tools, ...opts, onEvent: 扇出 })`
  —— **复用 `G9-02` 已经落好的 `onEvent` 接缝**，所以订阅拿到的事件与日志那一行**逐字同源**，
  不存在第二套编码器。
- `subscribe()` = 在会话对象里维护订阅者集合；`run()` 每次把 `onEvent` 接到这个集合上
  ⇒ **订一次、跨多次 run 都收得到**（这正是「会话级」与「单次 run 级」的区别）。
  订阅者抛错**不影响 run**（包一层 try/catch，与 `RunRegistry.subscribe` 同款隔离语义）。
- 扇出必须是**稳定引用**：内存会话的日志只认领一次、`onAppend` 就是它 —— 每次 run 换一个新闭包
  等于把订阅者丢了（判据③正是这条的回归护栏）。
- 工厂**不在构造时开会话**（不读盘、不建文件）：会话日志由 `run()` 经 `EventLog.restore` 惰性打开，
  与今天 CLI/server 的时序一致。故工厂是**同步**的。

### 不复制装配（「同一语义只有一张表」）

`llm` / `decision` / `tools` **由调用方传入**，工厂不自己装配 —— 因为：
`assembleTools`（`packages/core/src/index.ts:115`）与 `assembleDecisionContext`（`:203`）**已经在策展面**，
嵌入方拿得到；而 daluo 自己那份**全量**装配（凭证链 + 插件 + 技能 + 记忆 + escalate + 确认通道）
是 `packages/cli/src/cli-shared.ts:180` 的 `setupSession`，**属产品决策不是契约**。
工厂若在这里再写一份，就是第二份装配逻辑（必然与 CLI 漂开）。**故本片只做「会话对象」这一层。**

## 边界（如实界定）

- **「不落盘」= 主会话日志不落盘。** 工具结果溢出产物、子代理日志仍按各自规则落 cwd
  （`runner.ts:689` 的 `SUBAGENTS_DIR` 等）—— 故工厂缺省**不装配子代理**（`enableSubagent` 缺省关，
  同 `RunInput` 既有缺省）；要用就显式开（开了就接受它按既有规则落盘）。
- **内存会话不可续跑**：没有恢复源，「续」这个动作在内存会话上无意义。同一 `AgentSession` 上的
  多次 `run()` **共享** seq 与 sessionId（继续往同一份内存日志 append）。
- **`onEvent` 归工厂独占**：订阅走 `subscribe`，`run.opts` 不收 `onEvent`（两条路都开就会打架）——
  `SessionRunOptions` 里已经把它剔掉了（编译期就拦）。
- **`RunOutput.logFile` 在内存会话下是标签**（`memory:<id>`）不是路径 —— 别拿它去 `readFile`；
  判它是不是内存会话用 `isMemoryLogRef`（**别自己比前缀**：那是第二份口径）。
- **写者锁在内存会话下不宣告**：内存会话与盘上会话互不干扰，`DALUO_QUEUE` 那套跨进程写入仲裁
  对它没有意义。
- **登记表不自动回收**（如实记）：`event-log.ts:169` 的 `inMemoryLogs` 只增不减 —— 条目数与
  「进程内创建过的内存会话数」同阶。本片没有 dispose API（嵌入式典型用量是个位数的会话）；
  长期高频造会话的宿主若要回收，见演进。
- **同标签 = 同一份**：显式给两个会话同一个内存标签属用法错误（同「拿同一个文件开两个会话」）。
  行为是确定的但各自成流：谁最后 `run()`，`restore(标签)` 就指谁。缺省标签带 uuid ⇒ 天然唯一。
- **裸标签不是内存标签**：`createInMemory('s1')` **抛**（不猜你的意图、也不悄悄写盘）；
  内存会话要么 `memoryLogRef(id)`，要么在工厂里省略 `logFile`（那时标签是自动生成的 `memory:<uuid>`）。
- **并发 append**：`append` 对同一份日志是**串行**的——同 seq 的并发调用一成一败（后者报「seq 不单调」），
  不同 seq 的按提交顺序落盘。`nextSeq()` 是同步快照、**取号不是预留**：并发写的正确形态是一次一条
  （`await` 之后再取号），别把号跨 `await` 带出去（issue #14，见 `event-log-history.md`）。

## Testing Decisions

判据钉在**真数据**上：真 `AgentRunner` + 脚本化 `LlmClient`（`fetchMock` 逐轮喂答复）+ 真事件，
**不手写事件、不绕过 dispatch**。三个文件共 **20** 条（`packages/core/test/`，先红 8/8 起）：

- `session/log-ref.test.ts`（3）：造标签 / 认标签 / **反向**（`'s1.jsonl'` / `/tmp/x/s1.jsonl` / `'memory'` /
  `'memory-s1.jsonl'` / `'memory:'`（空 id）/ `/tmp/memory:s1.jsonl`（中缀不算）都不许被认成标签 ——
  认错会让**真会话静默不落盘**）。
- `session/memory-log.test.ts`（10）：★**不落盘**（`append` 之后 cwd 与临时目录里都没有该标签的文件）+
  内存档**同样拒收** seq 不单调 / sessionId 不一致 / 孤儿 `tool/result`（证明「只换存储、不换语义」不是空话）+
  `onAppend` 只在成功后外发 + 写者锁 no-op + **登记机制**（`createInMemory` 不登记、认领后 `restore` 拿同一实例）。
- `agent/agent-session.test.ts`（7）：★**三行跑起来**（工厂 → `subscribe` → `run`）；★**省略 `logFile` ⇒ 内存会话**
  （`logFile` 是标签、盘上真没有那个文件）；★**订阅事件与日志逐字同源**（内存会话收到的事件 `type` 序列
  ≡ 文件会话 `loadEvents` 的）；★**订一次跨多次 run**（seq 承接 1..n、不重号）；订阅者抛错不影响 run；
  退订后不再收；★**文件会话可续跑**（`--resume` 语义：入参 id ≠ 历史 id 时取历史的）。

**行号校正的验收**：`git diff --stat packages/core/src/agent/runner.ts` 为空（零位移自证）；
`event-log.ts` 的位移经 `git diff` 逐处核对后校正了 4 处引用（见 Solution 末段）。

## Out of Scope

- ~~**传输抽象分层（CBOR 分帧、传输中立客户端）**：`H#27` = `G9-15`（仍未落，仍 Out of Scope）。~~ **已落**（2026-10-08，`spec/framed-transport.md`）——
  分帧 / 传输 seam / 消息 / 客户端 / 载体适配器在 `@daluo/protocol`。**CBOR 载荷编码**与 `unix` / `stdio` 适配器
  仍在该文件的 Out of Scope（编码与分帧正交，等有真消费方）。
- ~~**会话树 / 分支 / 分支摘要**：`H#29` = `G9-17`。~~ **已落**（2026-10-08，`b54fdc7`，`spec/session-tree.md`）。
- ~~**扩展面显式二分（事件只读观察 vs hook 可改执行）**：`H#30` = `G9-16`。~~ **已落**（2026-10-08，`spec/extension-surface.md`）——
  本文件的观察面（`subscribe` / `onAppend` / `snapshot()`）从此在**运行时**也只读（事件进日志即深冻结、快照交出冻结拷贝）。
- **「batteries-included」工厂**（自己解析凭证链 / 装插件 / 装技能 / 建确认通道）：那是 `setupSession`
  的职责，属产品装配不是契约（见上「不复制装配」）。
- **语义化版本政策 / 多包切分**：同 `spec/sdk-surface.md` 的 Out of Scope（等真有外部消费者再定）。
- **把内存会话导出成文件**：`EventLog` 的 `snapshot()` 已经给了全量事件，序列化是调用方的事。
- **`dispose` / 登记表回收**：内存会话的日志随登记表存活到进程结束；加一个显式释放入口要连带决定
  「释放后同标签 `restore` 该给什么」，本片不猜（真需要时按使用方证据定）。

## 演进

> 这一节已迁出（2026-11）：正文见 `embedding-sdk-history.md`（同名小节）。

## 演进：会话级串行（issue #59，2026-11-19）

**问题**：盘上会话的第二个并发写者会被跨进程写者锁拒掉（`WriterBusyError` → 409）；内存会话
（`EventLog.createInMemory`）既不落盘、也没有锁，而 `AgentSession.run()` 直接 `new AgentRunner().run(...)`
**没有队列**。同一 session 并发两次 `run()` ⇒ 两条链各自 `nextSeq()` 写同一份内存日志（重复 seq / 交错事件），
盘上被保护的场景在内存载体上裸奔。

**做法**：`createAgentSession` 内部一条**会话级串行队列**（promise 链，内存与盘上共用）：第二次 run 等
第一次结束再开始（同进程内「等待」才是对的语义，而不是拒绝）；前一次失败不毒化队列（照常跑下一次）。

**边界（如实记）**：串行只覆盖**同一个 `AgentSession` 对象**；不同进程/不同对象打开同一份内存标签由
`EventLog.createInMemory` 的登记表指认同一实例，但那是另一条线（跨进程内存会话本来就不存在）。
盘上会话的跨进程并发仍由写者锁拒（409），语义不变。

**测试**：`agent-session.test.ts`（同一 memory session 并发两次 run ⇒ 严格串行：第二个 LLM 调用在第一个
完整结束后才开始；订阅到的事件 seq 严格单调、无重复）。
