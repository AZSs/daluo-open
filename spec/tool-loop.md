# Tool 循环 v1（agent 真实做事）

> 状态：**accepted（已实现，typecheck 0 错 + tool 循环 24 用例全绿 + 真实 tool 冒烟通过）**。让 agent 能调真实工具做事并看结果继续：LLM 返回 tool_calls → 执行工具 → tool/result 回 LLM → 直到最终答案。
> 编排走 scheduler step（三原则③：循环=游标回归，非 for/while）。契约/fold/tools/决策点已就位，本 spec 接起来。
> hub function calling 已实测（返回 `finish_reason:"tool_calls"` + `message.tool_calls`；`tool` role 消息回传可续）。

## Problem Statement

AgentRunner 目前只会纯文本对话：request step 把 user prompt 喂 LLM → 拿 content → append → 结束。工具集（read/write/bash）已就位但**没被调**——LLM 无法让工具做事。缺：transport 传 tools + 解析 tool_calls；把工具执行接进 scheduler；tool/result 回给 LLM 让它继续。

## Solution

三个改造点联动：
1. **transport**：LlmClient.complete 支持 tools 参数 + 解析响应 tool_calls；ChatMessage 支持 tool role。
2. **to-llm 映射**（纯函数）：fold 态 messages → LLM ChatMessage[]（含 assistant 的 tool-call 块 → tool_calls、tool/result → tool role）。
3. **scheduler 编排**：request step（有 tool_calls → 去 tool-dispatch，无 → end）+ tool-dispatch step（执行工具 + append tool/result → 回 request）。最大 tool 轮护栏。

### 领域语言

**tool_calls**：LLM 响应里要求调工具的声明（OpenAI 格式：id + function.name + function.arguments JSON 字符串）。
**tool role**：回传给 LLM 的工具结果消息（tool_call_id + content）——让 LLM 看结果。
**tool-dispatch step**：执行 tool_calls 的 step（dispatch before/tool 决策点 → 真跑工具 → append tool/result）。

## User Stories

1. 作为 agent，我想 LLM 需要读文件时能返回 read_file 的 tool_call，以便工具被执行。
2. 作为核心，我想 request step 见 tool_calls 就去 tool-dispatch（游标回归），以便循环表达在 step 不在 for。
3. 作为 agent，我想工具结果 append 成 tool/result 事件并回传 LLM（tool role），以便 LLM 看结果继续。
4. 作为核心，我想给 LLM 传 tools 声明（name/description/parameters schema），以便 LLM 知道能调什么。
5. 作为核心，我想 tool 循环有最大轮护栏，以便不无限调工具。

## Implementation Decisions

### 1. transport（client.ts 演进）

```ts
interface ChatMessage =
  | { role: 'user' | 'system'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

interface LlmToolCall { id: string; name: string; arguments: string }  // arguments 是 JSON 字符串

// complete 增 options.tools?: LlmToolDef[]
interface LlmToolDef { type: 'function'; function: { name; description; parameters } }

interface LlmResponse {
  content: string
  reasoning?: string
  tool_calls?: LlmToolCall[]   // 新：非空时要求调工具
  finishReason: string
  usage?: ...
}
```

- 请求带 tools（若给了）；响应解析 `message.tool_calls` → `tool_calls`。
- **协议形态教训（真实冒烟踩坑）**：请求消息里 assistant.tool_calls 每项是 `{id, type:'function', function:{name, arguments}}`（function **嵌套**，漏 type 或漏 function 都会 HTTP 400 "missing field type/function"）。响应解析成扁平 `LlmToolCall {id, type, name, arguments}`（解嵌套方便 request-step），发送用 `LlmToolCallWire`（嵌套）。二者类型分开，见 client.ts。
- 向后兼容：不带 tools/无 tool_calls 时行为同 v1（纯文本）。

### 2. to-llm 映射（`agent/to-llm.ts` 纯函数）

```ts
foldToLlmMessages(state: FoldedSession): ChatMessage[]
```

- `message/user`（content string）→ `{role:'user', content}`。
- `message/assistant`：text 块 + tool-call 块。
  - 有 tool-call 块 → `{role:'assistant', content: 文本或 null, tool_calls:[{id,name,arguments:JSON}]}`。
  - 无 tool-call → `{role:'assistant', content: 文本}`。
- `tool/result`（fold 后 toolCalls map 含 output）→ 每条 tool-call 块对应 `{role:'tool', tool_call_id, content: JSON.stringify(output)}`（工具结果序列化回 LLM）。
- **`content` 必须是非空 JSON 文本**（演进 2，见 Further Notes）——空产物在**写入边界**（`budgetTurn`）就
  归一化成带工具名的占位文案，投影侧（`to-llm.ts`）另设一道守卫兜住旧日志。**这是协议硬要求**：
  `content: undefined` 会被 `JSON.stringify` 整个丢掉 ⇒ tool 消息缺 `content` ⇒ 多数 provider 报 400。
- **顺序**：事件序即消息序（assistant tool-call 后紧跟其 tool role result）——从 fold state 重放，toolCalls map 按 call 序配 result。
- reasoning 不进（契约）。
- 纯函数——fold 态 → LLM messages，独立测。

### 3. scheduler 编排

**request step**（改造）：
```ts
run: append assistant 事件：
  - response 有 tool_calls → content 里放 tool-call 块（每个 tool_call）→ {next:'tool-dispatch'}
  - 无 tool_calls → content 放 text → {next:'end'}
```

**tool-dispatch step**（新）：
```ts
run:
  - 消费 fold 态 toolCalls 里「待执行」的 call（有 entry 无 output = 刚声明未执行）——单一真相源，
    不反向扫 messages（fold 已把 tool-call 块提取进 toolCalls；历史已执行的都有 output）
  - 每个：dispatch before/tool 决策点（可拦/改名）→ 找注册工具执行 → append tool/result（output 或 error）
  - 有执行错误：tool/result 带 error message（LLM 看错继续）
  - → {next:'request'}（游标回归，LLM 看结果继续）
```
- 零工具集 / 无待执行 call → fail-loud throw（装配错防御，见 Testing「装配错保护」）。

- 工具注册：StepContext 加 `tools?: Record<string, Tool>`（name → Tool），runner 装配。
- 护栏：scheduler 已有 MAX_STEPS 1000，tool 循环天然受其限；若需更严 tool 轮数，step 内计数器（经 ctx）——v1 用 scheduler 护栏即可，不加第二计数。

### 4. runner 装配（AgentRunner.run 演进）

- ctx 增 `tools`（daluoTools by name）。
- 循环终止：LLM 最终给纯文本（无 tool_calls）→ request step 回 end。
- reply = fold 态最后 assistant 文本（含 tool 循环后的最终答案）。

## Testing Decisions

- **测什么**：映射纯函数 + 循环编排（mock LLM 模拟 tool_calls 序列）。
- **好测试的样子**（to-llm 映射）：①user+assistant text → 两 ChatMessage；②assistant 含 tool-call → tool_calls 正确（arguments JSON）；③tool result → tool role 消息；④顺序正确。
- **好测试的样子**（tool 循环）：⑤mock LLM 第一次回 tool_calls、第二次回最终文本 → log 含 assistant(tool-call)+tool/result+assistant(text) 且 runner reply=最终文本；⑥before/tool 决策点拦截；⑦工具 error → tool/result 带错；⑧LLM 调了 tools 里未注册的工具名 → tool/result 带 error result（不崩）。
- **装配错保护**：零工具集时 tool-dispatch 直接 throw（正常路径不带 tools 则 request 不传 tools → LLM 不回 tool_calls → tool-dispatch 到不了；被调到 = runner 装配漏了 tools，开发期应炸，不静默）。
- **在哪测**：`packages/core/test/agent/to-llm.test.ts` + `packages/core/test/agent/tool-loop.test.ts`。
- **真实冒烟**：CLI 用真 key 跑一次"读文件"请求，验证 LLM 真调 read_file 并正确报告（已通过 2026-09-07，DALUO_TOOL_LOOP_SECRET_42 读回）。

## Out of Scope

- 沙箱/权限（before/tool 决策点后续 plugin）。
- 并行工具执行 / 工具重试。
- 增量流式 + tool_calls（transport 流式后续）。
- 多 session / 会话管理。

## Further Notes

- **统一结果预算（演进，spec/result-budget.md）**：tool-dispatch append 前 `budgetTurn` 对整批产物做 A 级单结果 + B 级每批聚合字符预算——超限落盘 `ctx.toolResultsDir`（CLI 装配在 policy cwd 内）+ persisted-output stub，事件存有界 stub = agent 决策真相（可重放），溢出文件 = 可丢弃派生缓存；无产物根 → 内联省略 fallback。
- **空产物归一化（演进 2，2026-09-21）**：`ToolOutcome.success.output` 是 `unknown`，`undefined`/`null`/
  纯空白字符串会产出**空 tool 结果**——`JSON.stringify(undefined)` 返回 `undefined`（不是字符串），
  于是 `to-llm` 折出来的 tool 消息**没有 `content`**（协议不合法）；`''` 则序列化成 `'""'`（模型读作
  「什么都没有」）。上游同族事故：claudecode `utils/toolResultStorage.ts:266-288` 的 inc-4586——
  空结果让 prompt 尾部出现可被匹配成回合边界的停序列 ⇒ **整回合零输出**。
  - **落点两处**：①**写入边界** `budgetTurn` 的 `normalizeToolResultOutput`（根治——日志即真相，真相里
    不该有「内容缺失」这种不可判读形态；且归一化在**预算之前**，空产物不会以 `len=0` 混过 A 级）；
    ②**投影边界** `to-llm.ts` 的 `toolResultContent`（兜住本笔之前**已落盘**的旧日志——`fold` 的
    `target.output = event.output` 会**建键**，故 `'output' in callState` 为真，不兜就会发出空 content）。
  - **文案带工具名**（对齐 claudecode `(${toolName} completed with no output)`）：`（read_file 没有返回内容）`；
    有图无文字时改说「结果在随附的图片里」（对齐它的「非文本块算非空」——本仓产物与图并列，故文案要说清）。
  - **判定只针对顶层产物**：`0` / `false` / `[]` / `{}` **不算空**——那是信息（「匹配 0 条」「集合为空」），
    归各工具自己渲染成人话（本仓既有的 `(清单为空)` / `(空 workflow)` / `(空文件——无内容可读)`）。
    **与 claudecode 的一处有意分歧**：它的 `isToolResultContentEmpty` 把空数组也判空——它判的是 **content
    块数组**；本仓 `output` 是工具自定的载荷，`[]` 是「答案就是空集」，不该被通道吃掉。
  - **顺带诚实化的类型**：`to-llm.ts` 的 `jsonStringify` 返回类型原写死 `string`（**契约说谎**——
    `JSON.stringify(undefined)` 返回 `undefined`），已改成 `string | undefined`；`arguments` 那一处补 `?? '{}'`
    （`input` 契约必填，故是防御性兜底——不让 `arguments` 字段整个消失）。
  - 判据：`to-llm.test.ts` 10 条（4 空形态 + 图 + 4 反向对照 + arguments）+ `tool-result-budget.test.ts` 10 条
    （4 空形态 + 图 + 4 反向对照 + 归一化早于预算）；
    **变异 2 条**：M-A 去掉写入边界的归一化 ⇒ 预算侧 6 红（反向对照仍绿）；M-B 投影守卫换回裸
    `jsonStringify` ⇒ 投影侧 5 红。两边 vitest 退出码均 **1**，还原后 39 全绿。
- **循环=游标回归**：request → tool-dispatch → request 是 scheduler outcome 链，无 for/while（三原则③）。
- 工具 error result 也 append tool/result（output 是 error message 结构）——LLM 看错决定重试/换法/告诉用户。
- tool_calls 的 arguments 是 JSON 字符串。**parse 在 request step**（append assistant 前解析成对象）——arguments 非 JSON = LLM 上游异常 → **fail loud throw**（不 append 坏 tool-call 污染会话真相；Spec 决策：坏 arguments 是上游错，中断让调用方知道，不塞哨兵/魔法键）。
