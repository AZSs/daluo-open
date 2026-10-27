# AgentRunner v1（真实单轮 agent 会话）

> 状态：**accepted（已实现，typecheck 0 错 + AgentRunner 单测 5 用例全绿 + 真实整链冒烟通过）**。把已落地的模块串成一次**真实 agent 会话**（真实 LLM + 真实落盘）——验证 CLAUDE.md「能真正运行」：真实 exec、真实持久化、真实协议。
> 实现落 `packages/core/src/agent/runner.ts`；CLI 落 `packages/cli`（薄壳，另 spec/随本实现）。

## Problem Statement

契约/fold/存储/EventLog/scheduler/LLM transport/决策点全部独立可跑，但**没有任何东西把它们串成一次会话**：用户一句话进去，真实 LLM 回应，会话落盘，能再恢复。需要一个 AgentRunner 编排这次真实单轮对话。

## Solution

AgentRunner：起 session（EventLog.create）→ append `session/created` + `message/user` → 用 scheduler 跑一个 request step（dispatch before/request 决策点 → 真调 LlmClient 非流式 → append `message/assistant`）→ 返回（回复 + 落盘路径）。单轮（transport 无 function calling，tool/多轮后续）。

### 领域语言

**AgentRunner**：一次真实会话的编排者——把 EventLog + scheduler + transport + 决策点接成可用闭环。
_Avoid_: runner 自己做逻辑分支（分支在 step/scheduler）；runner 只装配。

## User Stories

1. 作为用户，我想 `daluo run "帮我写个 hello.ts"` 让真实 LLM 回应并把会话落盘，以便看到一次真实 agent 会话跑通。
2. 作为用户，我想 run 输出回复文本 + 会话日志路径，以便知道发生了什么、在哪。
3. 作为核心，我想 run 前 dispatch before/request 决策点，以便 plugin 能在真实请求发出前拦截/改。
4. 作为核心，我想会话真实 append 进 EventLog（JSONL 落盘），以便能 restore 续跑。

## Implementation Decisions

### 1. StepContext 演进（接线点）

scheduler 的 `StepContext` 从「overflow 信号」扩展为 runner 装配上下文：
```ts
interface StepContext {
  overflow?: { triggered: true } | { triggered: false }
  llm?: LlmClient            // request step 用
  decision?: Context         // cordis Context：dispatch 决策点用
}
```
request step 从 `ctx.llm` 拿 transport、`ctx.decision` 派发 before/request。均 optional——scheduler 纯函数可测性保持（无 llm 时 request step 可 mock/跳过）。

### 2. AgentRunner（装配 + 编排，非分支）

```ts
export interface RunInput {
  prompt: string
  sessionId: string
  logFile: string
  llm: LlmClient
  decision: Context
  tools?: readonly Tool[]                 // 注册工具集（tool 循环）
  autoCompact?: { maxMessages: number; keepMessages: number }  // 每轮后超阈值自动 compact（长会话自愈，见 spec/compaction.md）
}
export interface RunOutput {
  reply: string
  logFile: string
}

export class AgentRunner {
  constructor() {}
  async run(input: RunInput): Promise<RunOutput>
}
```

- `run`：EventLog.create(logFile) → append session/created(seq1) + message/user(seq2, prompt) → 用 scheduler（request step）+ ctx 跑 → 取 fold 态最后 assistant 文本作 reply → 返回。
- **不做**多轮/tool/overflow 编排——v1 单轮，scheduler 机制已就位，多轮是后续 agent 流程（新增 step）。

### 3. request step（真实，落文件）

`agent/request-step.ts`（依赖经 ctx 注入，与 detectOverflowStep 读 ctx 一致，无双通道）：
```ts
const requestStep: Step = {
  id: 'request',
  run: async (ctx, log) => {
    const llm = ctx.llm
    const decision = ctx.decision
    if (!llm || !decision) throw new Error('request step: ctx 缺 llm/decision 装配') // fail loud
    // dispatch before/request 决策点（可拦截 → 抛/短路）
    const pending = { messages: 从 fold 态提取, model: llm.model }
    const req = dispatchRequestPoint(decision, pending)
    const res = await llm.complete(req.messages, { model: req.model })  // complete 支持 model 覆盖
    // append message/assistant（content 仅 text；reasoning 不进日志）；sessionId 从 log.state 取
    await log.append({ ...assistant 事件, content: [{ type: 'text', text: res.content }] })
    return { next: 'end' }
  },
}
```
- 从 fold 态（log.state）取 messages 喂 LLM；reasoning_content 丢弃（契约决策）。**但流式下它会经 `onAssistantDelta({kind:'reasoning'})` 外发**（2026-09-16，spec/streaming.md 演进2）：丢弃说的是**日志**，不是显示。
- **complete 带 model 覆盖**：transport 的 `LlmClient.complete(messages, { model })` 支持按请求覆盖 model + `LlmClient.model` getter（before/request 决策点改 model 生效）——transport 的向后兼容增强，见 spec/llm-transport.md。
- 决策点 dispatch 失败/LLM 抛错 → step throw → scheduler 上抛 → **v1 runner 原样上抛**（测试④锁 run rejects）。on/error 决策点转错误输出是后续（RunOutput 当前无 error 通道）。

### 4. 持久化

- `run` 收到 logFile（调用方定路径，如 `.daluo/sessions/<id>.jsonl`）。
- 落盘真实 JSONL（EventLog append 即 fsync）。runner 返回 logFile 供 restore。
- CLI 层负责 mkdir 目录 + 传 sessionId/logFile——runner 不碰目录管理（沿用模块化边界）。

## Testing Decisions

- **测什么**：runner 编排行为（append 序列、回复提取、决策点接线）——LLM mock 注入。
- **好测试的样子**：①run 后 log 含 session/created + message/user + message/assistant 且 seq 连续；②回复 = fold 态最后 assistant 文本；③mock LLM 返回 → content append 正确、reasoning 不进日志；④before/request 拦截（decision ctx on listener throw）→ run 抛；⑤before/request 改 model → mock LLM 收到改后 model；⑥真实落盘文件可 restore（EventLog.restore 回同态）。
- **在哪测**：`packages/core/test/agent/runner.test.ts`（mock LLM + 真 EventLog 临时文件）。真实 LLM 冒烟属 CLI/手动（transport 已 smoke）。
- **seam 确认**：只测 runner 公共接口 run(input)；LLM 注入 mock、decision 用真 cordis Context、EventLog 用临时文件。

## Out of Scope

- CLI 包（`@daluo/cli`，薄壳读 env + 调 runner 打印——本实现配套建最小，或另 spec）。
- tool 执行 / 多轮续跑 / overflow 恢复编排（transport 无 function calling，后续）。
- on/error 决策点接入真实错误路径（后续）。
- session 目录管理（沿用：调用方传 logFile）。

## Further Notes

- **本模块是「串起来」的分水岭**：跑通 = 事件日志(①) + steps(③) + 决策点(②) + 真实 transport 第一次协同产出真实会话。
- 真实冒烟：CLI 或手动脚本用 .env 真 key 跑一次完整 run（非单测——单测 mock LLM 保持确定性）。

## 演进：承诺账本与断线检测（2026-09-21，G4-38 / H#5、H§2.3#1、H§4#9）

**缺口**：agent 在对话里许下的承诺、留下的待办、未验证的假设——**没有任何检测器**盯着它们。
`goal`/`todo` 只是「记下来」，没有「久了没兑现就告警」；而长任务最常见的失信形态就是
「说过要补测试、要更新文档、要回头验证某个假设，然后再也没有回头」。

**参考实现**：spica `src/workflow/foreshadow-machine.ts:40`——`advanceForeshadow` 三动作
（`plant`/`resolve`/`checkBroken`），**纯函数**返回 `{state, ops}`；超阈值（它默认 50 章）未回收
标 `broken` 并**产出 op**，副作用交编排层。把「伏笔」抽象掉就是**「任何被承诺但未完成的事」**。

**本仓做法**（`session/commitment-ledger.ts` + `request-step` 的提醒接线）：

| 设计点 | 做法与理由 |
|---|---|
| 账本来源 | **从事件日志推导**（`commitmentsFromEvents` 读 `todo/update` 的整表快照）：未完成项 ⇒ `plant`，之后不在册/已完成 ⇒ `resolve`。不另立真相（原则①）——承诺的证据本来就是模型自己写的清单 |
| 「轮」的口径 | 用**事件 seq**（本仓天然的游标），不引第二个时钟 |
| 状态机 | **纯函数** `advanceCommitments(state, action) → {state, ops}`，自己不落盘、不提醒（对齐 spica 的 `apply_*` 模式） |
| 幂等三条 | ①`plant` 同 id **不覆盖**（原话与原轮次才是承诺的证据）；②`resolve` 不存在的 id **无副作用**（连状态对象都不新建）；③`checkBroken` 对已 broken 的**不重复告警** |
| 阈值 | `DEFAULT_BROKEN_TURNS = 30`（轮）；判定是**严格大于**（恰好等于不算断线） |
| 副作用出口 | `request-step` 把 ops 落成**模型可见的提醒块**（`context/injected`，决策 7 的既有通道），**不新开事件类型**——新开一个只在日志里躺着的事件，正是本条要防的「只写日志、没人看见」 |
| 提醒去重 | 每个承诺**只提醒一次**（`ctx.commitmentsWarned` 进程内簿记）：断线是**状态**不是新闻，每轮都报会把提醒通道灌成噪声、模型学会忽略它 |

**有意不做**：不自动「续跑」这些承诺（`spec/goal.md` 的 Out of Scope 已判「goal 驱动的自动续跑」不做）——
本条是**检测器**，不是驱动器；发现断线后怎么办由模型/用户决定（提醒文案里给了两条出路：现在做掉，或明确说清不做了）。

**判据**：`core/test/session/commitment-ledger.test.ts` 14 条——状态机 9（plant 记埋设轮次 /
★同 id 不覆盖 / ★不存在 id 无副作用 / 已 resolved 不重复回收 / ★超阈值出 op 且标 broken /
严格大于 / ★第二次 checkBroken 不重复出 op / 默认阈值常量 / 人话文案含 id 与轮次）+
日志推导与提醒 5（★未完成 ⇒ plant、完成 ⇒ resolve / ★一直挂着仍是 pending / ★超阈值出提醒且**跨轮不重复** /
没超阈值不打扰 / 已完成的到死都不提醒）。

**变异（退出码均 1）**：**M-AO** `checkBroken` 不产出 op ⇒ 4 红；**M-AP** `plant` 同 id 覆盖 ⇒ 1 红；
**M-AQ** 已 broken 重复告警 ⇒ 3 红；**M-AR** 推导时把已完成项也 plant ⇒ 1 红。

## 演进：风格漂移的可计算指标（2026-09-21，G4-40 / H#6、H§2.3#3）

**缺口**：「输出风格/行为前后不一致」只能靠人感觉——**无法回归、无法告警、无法做闸**。

**参考实现**：spica `src/workflow/style-fingerprint.ts`——**零 LLM** 特征提取 → 按经验上界归一化 →
漂移度 = `1 − 余弦相似度` → 超阈值产 `[critical][style]` note；并明确**不存高频词**（跨章词表不稳）。

**本仓落到「编码 agent 的回复形态」上**（不是小说文风）：真正会漂的是**形态**而不是辞藻——
八维、全部零成本、**不依赖任何词表**：句长 / 短句比 / 段长 / **代码块占比** / 行内代码占比 /
列表行占比 / 标题行占比 / 中英比。

- **为什么要归一化**：各维量纲差得远（句长 ~40、比例 ~0.9）⇒ 不归一化就只有「数值大的维」在余弦里说话
  （漂移度退化成「句长变化度」的别名）。按经验上界压到 0–1 附近后每维贡献可比；上界取本仓真见过的偏大值，
  超界不截断（极端形态照样有信号）。
- **指纹不存词表**：`StyleFingerprint` 只有 8 维数值 + 回复条数（有判据钉「序列化里不含原文」）。
- **阈值可配**（缺省 `STYLE_DRIFT_THRESHOLD = 0.25`，照参考实现）；没超阈值**不产 note**（正常波动不报警）。
- **出口在读侧**（`daluo usage` 每会话多一行）：`styleDriftForEvents` 取 assistant 文本，**固定首
  `BASELINE_REPLIES` 条（5）当基线、最后 5 条当现状**（2026-09-22 自审修正之二从「前后各半」改的，
  理由见下文）；样本 < 2×N（< 10 条）⇒ 不报（不拿两句话当风格）。
  **有意不放主循环**：给模型塞「你的文风漂了」的噪声收益不明，而这个数**给人看**才可行动
  （spica 把它喂 rewrite 闭环是因为那边有「重写」这个既定动作，本仓没有）。

**判据**：`core/test/agent/style-drift.test.ts` 13 条——特征 5（句长/短句/段长 / ★代码·行内·列表·标题四维 /
空文本不崩且无 NaN / ★归一化后各维可比 / ★指纹不含词表）+ 余弦与阈值 4（余弦三态含零向量 / 漂移 = 1−余弦 /
★否例：刻意改风格必越过阈值且出 `[critical][style]` / ★阈值可配 + 未超阈值不报）+ 读侧 4
（★前后两半突变被报出 / 样本太少不报 / 风格稳定不报）。

**变异（退出码均 1）**：**M-AS** 不归一化 ⇒ 3 红；**M-AT** 阈值形同虚设 ⇒ 3 红；
**M-AU** 代码占比恒 0（核心维失效）⇒ 1 红。

### 自审修正（2026-09-22）

两个独立自审轮（只读对照设计）抓出的**真问题**与修法，逐条见 `TODO.md` 的「自审轮修正」。

- **承诺账本的「轮」口径错了**：原先用**事件 seq** 当轮，而真实会话一个用户轮有 2–111 个事件 ⇒ 阈值 30「轮」
  不到一个用户轮就误报。改用**用户消息条数**。
- **`plant` 的 id 生命周期错了**：原先「见过这个 id 就永不入账」⇒ 已兑现的事**重开**会漏报；
  改为「只有还挂着（pending/abandoned）才算重复」，`resolve`/`abandon` 只结算最新那条 pending。
- **「不在册 ⇒ resolve」把换 todo 当兑现**：只有 `completed` 才 `resolve`；消失 ⇒ `abandon`（仍进断线候选）。
- **提醒去重不再用进程内状态**：改为按本函数生成的整句在 `context/injected` 里包含匹配（跨 run 与重启都对），
  删掉 `ctx.commitmentsWarned`。
- **风格漂移的行级统计**改走「去代码」文本（代码块里的 `#`/`-` 曾被算成标题/列表）。
- **已知边界（如实记）**：漂移指标实测噪声地板 p90≈0.175 / p99≈0.237 贴着阈值 0.25 ⇒ 只能抓**全维剧变**；
  **换语言必报**（中文→英文 0.83）——那是强信号但不是「形态漂移」，见 `TODO.md` 追加差距节。

### 自审修正之二：漂移指标的语言维与基线（2026-09-22）

- **语言维从漂移向量里拿出来**（`STYLE_DIMENSIONS = 7`，`latinRatio` 单列）：原先它与形态混在一个数里，
  「中文→英文」被判成 **0.830** 的「风格漂移」——那是**换语言**（性质不同的、更强的事实），
  与「形态漂了」不是一件事，混在一起读者既不知道发生了什么、也没法分别设阈值。
  现在语言由 `languageShift` 单列报告，`note` 里点名「这是**换语言**，不是形态漂移」。
  **诚实的边界**：换语言仍会通过**句长/段长**维部分反映（英文按字符计天然比中文长，实测 0.72——
  比原来的 0.83 低，但不是 0），所以「单列点名」才是可行动的形态。
- **基线改「固定首 N 条」（`BASELINE_REPLIES = 5`），现状取「最后 N 条」**：原先「前后各半」的基线会
  **随会话变长而移动**（同一会话在不同时间点给出不同基线），且把「早期计划 / 后期执行」这类
  **阶段结构**更容易当成漂移。样本下限相应提到 `2 × N`（≥10 条回复才判）。
- **判据**：`style-drift.test.ts` 18 条（新增：★语言维不进向量 / ★语言切换单列报 + note 点名 /
  ★固定首 N 基线 / ★中段变过又回基线不误报；「不存词表」那条改成按 `STYLE_DIMENSIONS` 断言）。
- **变异（退出码 1）**：**M-BF** 语言维塞回向量 ⇒ **2 红**；**M-BE** 基线退回「前后各半」 ⇒ **0 红**
  （**如实记**：这是**等价变异**——对一个「单次转变、无回摆」的会话，两种基线给出同一个结论；
  固定窗口的理由是「基线不该随会话变长而移动」，属于设计选择而非本组判据能区分的差异）。
  > **2026-10-23 补**：上面这个 0 红**已经补掉了**。原因是当时三条读侧判据的会话都只有 2N 条回复
  > （10~14 条），那种长度下「前后各半」与「首 N/末 N」切出的是**同一份切片**（10 条时半 = 5 = N）。
  > 新判据用 **20 条**回复（5 散文 + 15 代码），并把漂移度与**纯散文 vs 纯代码**的纯函数结果**逐值比**：
  > 基线一旦被稀释，这个数就变小 ⇒ M-BE 现在 **1 红**。教训：等价变异先看**输入长度**是否落在
  > 「两种算法重合」的那一档——那不是在测设计选择，是在测常数。
  >
  > 同次核对还量到一个产品事实：**真日志里这个读数几乎不出现**——85 份 `.daluo/sessions` 里只有
  > **1 份**的 assistant **文本**回复够 10 条（其余 84 份多为纯工具调用轮，`content` 里没有 text 分片）。
  > 这是「样本不足就不报」的预期结果（沉默是**有意**的，不是漏算），但也说明它现在基本没被 dogfooding
  > 覆盖到。重估条件：想让它在真实会话里常态出现 ⇒ 要么把样本单位从「回复条数」改成「字符量」，
  > 要么在**跨会话**层面算（同一项目多份日志合起来当基线）——后者是产品决策，不在本条范围内。

### 出场率取证与出口补一句（2026-10-23）

`daluo usage` 上这个读数是**每会话一行 note，只在超阈值时出现**——于是它沉默时，读者分不清
「算了、没漂」「样本不足没算」「压根没这功能」。按真日志把三件事量清楚：

| 量的是什么 | 结果 |
|---|---|
| 覆盖：85 份会话里几何够样本（≥10 条**文本**回复） | **1 份**（其余多数轮是纯工具调用，`content` 里没有 text 分片） |
| 那 1 份的实际漂移度 | **0.038**（阈值 0.25）⇒ **至今一次都没报过** |
| 跨会话口径（全目录 214 条文本按 `ts` 排序，首 5 vs 末 5） | **0.021** ⇒ 同样是哑的 |
| 同会话内相邻窗口（滑窗 5、步长 5，n=17）的漂移分布 | min 0.001 / 中位 0.042 / max 0.225，**0 个**超阈值 |

**两个候选治法据此判不做**（连重估条件一起记）：

- **跨会话合并算基线**：实测 0.021——不同会话间的**形态**本来就稳定（漂的是任务类型，不是文风），
  做了也是空转。重估条件：出现「同一任务在多份会话里反复跑」的样本集（那时任务差异不再主导）。
- **把锚点 `BASELINE_REPLIES` 从 5 降到 3**：门槛随之降到 6 条，出场会话数从 1 增到 3；但同会话
  相邻窗口的漂移中位 0.042、max 0.225 **已经贴着 0.25**（自审节记的噪声地板 p90≈0.175 / p99≈0.237
  是同一件事）——降 N 只会把噪声报成漂移。重估条件：换更稳的形态维（或按 token 而不是按字符计句长）后重测地板。

**做的那一件**：出口补一句汇总（`renderUsage` 末尾，纯函数 `格式漂移汇总`）——

    形态漂移：1/85 份够样本（≥10 条文本回复）；其中 0 份超阈值 0.25（最高 0.038）
    形态漂移：0/85 份够样本（每个会话要 ≥10 条文本回复才判——多数轮是纯工具调用，没有 text 分片）

即：**够样本就报覆盖 + 最高值**（不比阈值更不报，只是不再沉默），**一份都不够就把门槛与原因说出来**。
不逐行印「没漂」（84 行噪音），也不在超阈值时重复解释（逐行 note 照旧负责那件事）。

- 判据：`packages/cli/test/usage.test.ts` 3 条（样本不足含门槛与原因 / 够样本没漂 ⇒ `0 份超阈值 … 最高 0.000`
  且无 `[critical][style]` / 够样本真漂 ⇒ 汇总计数 1 且逐行 note 仍在）。
- 变异 2/2 真红：①不印汇总行 ⇒ 3 红；②删「样本不足」分支 ⇒ 1 红（正是那条 —— `Math.max` 空数组
  会印出 `最高 -Infinity`，所以这条判据同时守住「别拿 -Infinity 顶上屏」）。


## 演进：`RunOutput.sessionId` 必填 + `RunInput.onEvent`（2026-09-29，G9-02 / `C-competitors.md:70`、`:952`）

**缺口**：CLI 要把一次 run 的结果编码成**给机器读**的 `result`（`--output-format json|stream-json`，
契约见 `spec/cli-structured-output.md`），可 `RunOutput` 里没有**会话 id**——调用方手里只有 `logFile` 路径。
而 `--resume` 时**入参的 id 与日志里的历史 id 可以不同**，只有 runner 知道后者 ⇒ 机器可读的 result 缺了最该有的那个键。

**① `RunOutput.sessionId: string`（必填）**：事件的 `sessionId` 是会话真相的一部分，调用方不该从文件路径里**猜**。
做成可选就得在 CLI 写 `?? <新 id>` 兜底 —— 那正是「静默用错 id」，比必填带来的编译错误坏得多。

**代价（如实记）**：这是本仓**唯一一处**破坏性变更，代价落在**测试替身**上——
6 个 `packages/core/test/agent/*.test.ts` 共 **31 处**手写 `{ reply, logFile }` 的返回对象要补 `sessionId`。
`tsc --noEmit` 一次性把 31 处全指了出来（这正是必填的价值）；公开导出面（`api-surface.json`）**未变**——只是给既有 interface 加了一个字段。

**② `RunInput.onEvent?: (event: SessionEvent) => void`**：把 `EventLog.onAppend`（见 `spec/event-log.md` 演进节）透出到 runner 装配面，
让嵌入方能**逐条**看见「本次 run 新写入的事件」。

- 与既有的文件级信号**分工不重叠**：那个是「日志文件有更新」的**粗信号**，且在第 3 条 append **之后**才首次回调
  ⇒ 会漏掉 `session/created` 与首条 `message/user`；而 `onEvent` 从**第 1 条**起逐条给**事件对象本身**。
  要「逐条、无遗漏、带内容」的消费者（结构化输出 / SDK / 集成方）必须用 `onEvent`。
- **只在 `stream-json` 档才挂**：`text` / `json` 两档不装配 ⇒ 不给「没人在听」的路径白加序列化开销。
- 装配方式：`onAppend` 只在调用方给了 `onEvent` 时才经**条件展开**传下去，而不是传 `undefined`
  ——避免把**显式注入的接缝**静默顶掉（本仓踩过的形态）。

**判据**：`packages/cli/test/output.test.ts` 11 + `packages/cli/test/structured-output-e2e.test.ts` 9 + `event-log.test.ts` 新增 4。
其中真·子进程 e2e 钉住「流 ≡ 日志」（事件行与日志逐行相等）、以及 `--resume` 时 `result.session_id` 取**历史** id。

**变异（退出码 1）**：**M8** `sessionId` 改回用「入参那个」 ⇒ 真红（`--resume` 下静默报错 id）。
