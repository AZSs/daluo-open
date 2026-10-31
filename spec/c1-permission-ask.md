# C1 权限 ask-user（allow/ask/deny 三态 + 用户确认通道）

> 状态：**accepted（实现验证 2026-09-09）**。spec/compat-sirius.md 施工队列 #1。对齐 sirius Action 三态 allow/ask/deny + question 原语——daluo 现状只有 deny（policy `__policyDenied` → error result），agent 想干策略未定的事无用户拍板通道。完成判据：策略「ask」规则命中的动作，经交互通道问用户 → allow 放行执行 / deny 拒（tool/result error）；无交互通道（run/server 一次性）fail-safe deny。

## Problem Statement

真实 agent 改代码时，cwd 白名单内 read/write/bash 全部放行——但有些动作策略「没把握」，应让用户拍板：改敏感文件（.env/.daluo/**）、某些 bash 命令、cwd 外访问。sirius 语义：Action 三态 allow（自动放行）/ ask（问用户）/ deny（拒）。daluo 现在没有 ask 中间态，也没「向用户提问」的通道。

## Solution（最小三态，不引大机制）

### 1. 决策点产物加 ask 哨兵（同 __policyDenied 内存态模式）

```ts
// policy.ts（现有 PolicyDenied 旁）
__policyAsk: string        // 提问文本；dispatch 识别 → 走用户确认，不进事件日志（同 policy 哨兵）
isPolicyAsk(input)
```

### 2. policy 可配置 ask 规则

`PolicyConfig` 加 `ask?: { paths?: string[]; commands?: string[] }`（缺省无 ask = 现状两态）。
判定顺序（createPolicy）：**先 deny 硬规则**（禁命令/逃逸 cwd → __policyDenied）→ **命中 ask 规则 → 返回 __policyAsk**（含 tool+目标描述提问）→ 否则原放行（allow + 注入 cwd/sandbox）。
- `paths`：read/write 的路径命中（cwd 内解析比对）→ ask。如 `.env`、`.daluo/`。
- `commands`：bash command 含子串 → ask。

### 3. tool-dispatch executeCall 识别 ask → 用户确认通道

executeCall 现只认 isPolicyDenied。加：`isPolicyAsk(approved.input)` →
- **有 askUser 通道**（ctx 装配）：`const allow = await askUser(question)` → true 清标记继续执行；false → tool/result error「用户拒绝」。
- **无 askUser**（run/server 一次性、无交互）：**fail-safe deny** → error result「权限询问无交互通道（拒绝）」——ask 命中在不支持交互的环境不会悄悄放行。

### 4. 通道注入（RunInput.askUser → scheduler ctx）

`RunInput.askUser?: (question: string) => Promise<boolean>`（true=allow）。runner 把它放进 scheduler ctx；tool-dispatch 传给 executeCall。装配方：CLI **chat** 接 readline 二次确认；**run / server** 缺省不传 → 遇 ask 降级 deny（fail-safe）。chatLoop opts 加 `confirm`（注入可测），chatMain 用 readline 实现二次确认。server 的 HTTP permission 通道（sirius serve permission reply）留后续。

### 5. 与既有 deny 的关系

ask 不替换 deny：禁命令/逃逸永远 deny（不问，机器规则说了算）；ask 只给「策略该问用户」的动作。放行/拒绝最终都经 tool/result 回 LLM 决策。

> **2026-09-15 修订（M2-12，`spec/ask-channel.md` 决策 1）**：本条原来还有一句「**不进日志**」——
> 已改。原因有两条且都是实证的：①**审批是安全相关动作**（本 spec 的动机就是 agent 能 write/跑命令），
> 内存哨兵一停就没了，「批了什么」无法复盘；②**UI 只能经日志取**（宿主与 UI 跨进程，`/events` 是既有的
> 唯一会话视图通道）。修订后 LLM 仍然看不到提问过程（`ask/*` 是**元数据**事件，不进 `messages`，
> 见 `spec/ask-channel.md` 决策 1）。**本 spec 的 fail-safe 判据不变**：无通道 → deny（且不写事件）。

## 领域语言

**ask 态**：动作命中 ask 规则 → 暂停经 askUser 通道问用户，allow/deny 决定执行。
**fail-safe deny**：无交互通道时 ask 命中默认拒绝（宁拒不放行——安全默认）。
_Avoid_: ask 结果进事件日志（哨兵内存态，同 __policyDenied）；把 deny 硬规则降级成 ask（机器该拒的别推给用户）。

## User Stories

1. 作为用户，agent 想 write .env 时（ask 规则命中）chat 弹确认 → 我 y 放行执行 / N 拒绝。
2. 作为核心，ask 命中的动作经注入的 askUser 通道异步确认，无通道 fail-safe deny——不悄悄放行也不卡死。
3. 作为装配方，chat 接 readline 确认；run/server 缺省 fail-safe deny（后续 server 可接 HTTP permission 通道）。

## Implementation Decisions

- 哨兵：`PolicyAsk { __policyAsk: string }` + `isPolicyAsk`（policy.ts，同 PolicyDenied 并列）。
- createPolicy 顺序：deny 硬规则 → ask 规则 → allow 注入。返回 order 保 deny 优先（ask paths 与禁命令重叠时禁命令赢）。
- executeCall：先 isPolicyDenied（原）→ 再 isPolicyAsk（新）→ 走 askUser/fail-safe。executeCall 增参 `askUser`。
- StepContext.askUser：runner.run 把 input.askUser 放 ctx（scheduler.run 装配对象加 askUser 字段）。tool-dispatch run 读 ctx.askUser 传 executeCall。
- ChatLoopOptions.confirm + chatMain readline 二次确认封装；chat.test 注入 confirm mock 测三态 E2E。
- 权限确认是「会话内每次问」；session-scope allow 记忆（sirius allow session）**②排低**（不记 log、不引状态）。

## Testing Decisions（验证结果）

- policy.test +5：ask paths（.env / 目录前缀子路径）→ __policyAsk；ask commands 子串 → __policyAsk；**deny 硬规则优先于 ask**；未命中保持原 allow 语义。
- `packages/core/test/agent/permission-ask.test.ts` +4（executeCall 三态集成，mock LLM 写 .env ask path）：askUser allow → 工具真执行（.env 真被写，result 非 error，提问文本含 .env）；askUser deny → error「用户拒绝」且未写；**无 askUser（run 缺省）→ fail-safe deny「无交互通道」不悄悄放行**；ask 哨兵不进日志。
- `packages/cli/test/chat.test.ts` +1（confirm 通道全链）：chatLoop 挂 policy ask + mock llm 写 .env → confirm spy 真被调（提问含 .env）→ y 放行工具真执行。
- 关键修正是自审发现：policy ask 返回最初只带哨兵丢原 input（allow 后 schema 炸）——ask 哨兵与原 input 共存（同 read-first 门模式）。
- seam：askUser 注入（RunInput→scheduler ctx→executeCall）；哨兵不进日志断言。

## Out of Scope

- `question` 工具（agent 主动问偏好——非权限确认）→ **已交付**：`spec/ask-user-question.md`（工具对齐批2，`askQuestion` 通道 + `ask_user_question` 工具，chat readline 实现）。
- session-scope allow 记忆 / allow-session；HTTP permission reply 通道（server）；ask 规则 UI 配置。
- deny 规则转 ask；Guardian LLM 兜底审批。

## Further Notes

- 对齐 sirius：Action 三态语义 + question 原语拆开——C1 只做权限 ask；question 工具（agent 主动问）已独立交付（spec/ask-user-question.md）。
- fail-safe deny 保证 run/server（无交互）下 ask 规则不会静默放行——安全默认，宁可拒。
- 演进：session allow 记忆/HTTP 通道是按触发场景的后续，C1 不铺。
- **演进（2026-10-31）**：ask 等待**绑定 run 生命周期**——`executeCall` 的 `signal` 进入 ask 收口，
  中止即 fail-safe deny（通道侧写 `reason:'abandoned'`，复用既有值、无事件契约变更）；
  「无通道 → deny 且不写事件」不变。详见 `spec/ask-channel.md` 的 2026-10-31 演进节。
