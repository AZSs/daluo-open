# ask_user_question：LLM 主动问用户（工具对齐批次 2）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode AskUserQuestion / dsh ask_user_question / sirius-base ask_user_question——agent 需要澄清需求/偏好/选择时主动问用户。与 C1 权限 ask（`askUser` 布尔确认）**分离**的第二条通道。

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
- **tui/run/server**：v1 不提供（记 Out of Scope，不铺空壳——TUI 需 pending-question 态 + 选项渲染）。

### 3. 零新事件

问题在 assistant tool-call 的 `input`（已是事实）、回答在 `tool/result.output`（已是事实）——均可重放。不新增 SessionEvent。

## 契约影响

无。不动 schema/fold。

## Testing 判据

- 工具：自由文本 → output=answer；options 单选 → 「用户选择：…」；缺 question → error；通道抛 → error result。
- 装配：注入 askQuestion → 工具注册、回答进 tool/result；**不注入 → 工具集无 ask_user_question**（触发则「未注册」error）。
- chat：注入 askQuestion → LLM 调工具 → 问题到通道 → 回答回日志。

## Out of Scope

- TUI 的问答通道（pending-question 态 + 选项渲染，真实 UI 工作）。
- server 的 HTTP question 通道（同 c1 的 permission reply **②排低**）。
- 多轮追问/结构化表单（v1 单次问答）。
