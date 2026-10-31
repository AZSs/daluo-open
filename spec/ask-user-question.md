# ask_user_question：LLM 主动问用户（工具对齐批次 2）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿；TUI 通道于刀58 落地）**。参考 claudecode AskUserQuestion / dsh ask_user_question / sirius-base ask_user_question——agent 需要澄清需求/偏好/选择时主动问用户。与 C1 权限 ask（`askUser` 布尔确认）**分离**的第二条通道。

## Problem Statement

agent 面对歧义需求（用哪个包管理器？选哪个方案？）只能猜或停住。需要一个「LLM 主动向用户提问」的工具，让 agent 在有选项时给多选、否则自由文本。

## 关键决策

### 1. 与权限 confirm 分离（不改造 `askUser`）

**新增 `askQuestion`，不复用权限布尔通道。** 两者决策类型/fail-safe 不同：
- 权限确认无通道必须 fail-safe **deny**（安全默认）；
- 内容问答无通道应该**根本不提供工具**（模型不可见，别让它问一个没人能答的问题）。

硬把 `Promise<boolean>` 撑成问答（用布尔表达 options）是类型谎言。

```ts
export interface UserQuestion { question: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }
export interface UserAnswer { answer: string; selected?: string[] }
export type AskQuestion = (q: UserQuestion) => Promise<UserAnswer>
```

### 2. 装配点选 runner（运行内装配，仿 subagent）

`ask_user_question` 依赖 `input.askQuestion`——**有通道才注册，无通道工具不存在**（不做 fail-safe 分支）。

产品：
- **chat**：readline 实现（选项编号选 / 自由文本；EOF → throw → error result）。
- **tui**：**已提供**（刀58，与权限确认同一层，见下）。`PromptBridge.ask` → 屏上提问块
  （问题 + 候选 + `自己回答…` 一行）；无通道时工具照旧**不注册**（决策 1 的 fail-safe 不变）。
- **run/server**：v1 仍不提供（记 Out of Scope；server 那条同 c1 的 permission reply ②排低）。

### 2' TUI 的问答通道（刀58 落地，取代原 Out of Scope 第一条）

一处实现两条通道（`packages/cli/src/tui/prompt.ts`）：权限确认与模型提问**共用同一个提问块与同一份键位表**
——两者的交互面完全一样（屏上有东西等你按键），拆两套只会得到两份「等待态」实现和两套会漂的键位。

- **键位**（照抄 `dsh-TUI` `docs/interaction.md` 与 `claudecode` AskUserQuestion）：`↑↓` 移动 /
  `Space` 多选勾选 / `Tab` 切「自己回答」/ `Enter` 提交 / `1…9` 直选 / `Esc`、`Ctrl+C` 取消
  （提问 = 空回答 `answer: ''`，权限 = 拒绝）。
- **占位**：提问块占**输入区**的位置，不顶掉消息区——回答前要看得到模型刚说了什么。
- **不提交的两种空**：多选一个都没勾、自由行文本为空 ⇒ `Enter` 不提交（空回车不该被模型读成一种事实）。
- **多选 + 自己回答**：`answer` 是补充文本、`selected` 是勾选，**两者都交给模型**
  （工具层输出 `用户选择：a、b（补充：…）`；单选不拼——那里的 `answer` 就是选中项本身）。

### 3. 零新事件

问题在 assistant tool-call 的 `input`（已是事实）、回答在 `tool/result.output`（已是事实）——均可重放。不新增 SessionEvent。

## 契约影响

无。不动 schema/fold。

## Testing 判据

- 工具：自由文本 → output=answer；options 单选 → 「用户选择：…」；缺 question → error；通道抛 → error result。
- 工具：**多选 + 补充文本** → `用户选择：a、b（补充：…）`；多选无补充 → 只有选项（刀58）。
- 装配：注入 askQuestion → 工具注册、回答进 tool/result；**不注入 → 工具集无 ask_user_question**（触发则「未注册」error）。
- chat：注入 askQuestion → LLM 调工具 → 问题到通道 → 回答回日志。
- TUI（刀58，真 pty e2e）：提问块上屏（问题 + 候选 + 说明）→ 按键 → **模型真收到答案**
  （事实从 mock 侧记录的请求体取，不信屏上重绘的帧）；纯函数层的键位/渲染判据在
  `packages/cli/test/tui-prompt.test.ts`。

## Out of Scope

- server 的 HTTP question 通道（同 c1 的 permission reply **②排低**）。
- 多轮追问/结构化表单（v1 单次问答）。
- TUI 的**多问题一次问**（`questions[]` 批量）与提问历史翻看——v1 一次一问，排队 FIFO。

> 原「TUI 的问答通道（pending-question 态 + 选项渲染）」**已落地**，见决策 2'。


## 演进（2026-10-31）：`options` 参数校验——**一次报全**违规项，不静默丢（P2 小加固，上游 wave `454a92b17`）

**缺陷**：`run()` 只判 `typeof label === 'string'`——空 `label` 能过；形状不对的 option 被 `filter`
**静默丢弃**。后果不对称：模型以为选项都在，用户能选的项却悄悄变少（沉默比报错危险，且模型没有
纠正线索）。

**落法**：逐项校验 `label`（字符串且非空白）、`description`（可选，但给了必须是字符串）、option
必须是对象；**收集全部违规项后一次返回 error**（模型一轮就能改对），参数不合法时**不**发起询问
（不打扰用户）。合法 option 原样进通道（`description` 可选不补空串）。

**判据**（`core/test/agent/ask-user-question.test.ts` +3）：①空/纯空白 label ⇒ error 且通道调用数为 0；
②多项违规（下标 1/2/3）⇒ 一条 message 全部点名；③合法选项原样进通道。改动前 2 红（③本来就过）；
变异（回退成旧 `filter` 实现）⇒ 2 红后还原。
