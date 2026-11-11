# llm-errors.md 的演进记录（2026-11 从 `spec/llm-errors.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- 2026-09-28 立案并落（`G7-05` + `G7-08`）：勘察实测确认三件事——①溢出的多形态识别只有 5 支泛式，
  大量真实措辞**漏判后直接上抛**（run 崩而不是压缩恢复）；②413 完全不认；③「判定溢出不重试」只是
  状态码的副作用，**没有判据钉它**。收口：分类收成一张表（9 类闭集）+ 19 条正则表 + `400/413` 门 +
  空 body 特例 + CLI 错误面改成消费分类（取代类名 + 文案猜）。**类别只收有消费方的**，
  codex 那三类如实写进 Out of Scope。

### 2026-10-22：新增 `model-output` 档——模型吐的**工具参数**不是合法 JSON（GitHub issue #5）

**缺口的确切形状**：`request-step.ts` 里 `JSON.parse(tc.arguments)` 失败时抛的是一个裸 `Error`
⇒ `classifyLlmError` 落到 `fatal` ⇒ CLI 侧再落到 `unknown`。而 `unknown` 的 `retryable` 是 **false**：
宿主看到「一次采样抖动」被归成「不可重试」，只能人工介入——可这类失败**重跑一次大概率就好**。
归类错不是文案问题，是**让宿主的自动重试策略失效**。

**做法**：
- 新增 `LlmToolArgsError`（带 `toolName`），在 `request-step.ts` 的解析点抛出，消息里带参数原文
  （超 200 字符截断并注明总长——诊断要的是「它吐了什么形状」，不是整段 JSON）。
- 分类表新增一行 `model-output`：`retryable: true`、**`capacity: false`**。
  为什么 `capacity: false`：换模型解决不了「这次采样抖了一下」；把它算成 capacity 会触发**同 provider 换模型重发**，
  那是为了「模型不行了」准备的通道，用在这里等于每个抖动都换一次模型。
- `isLlmError` 认它（否则外部看到的是 `network` 兜底——那是**假事实**）。
- CLI 侧 `CliErrorKind` 加 `model-output`，`HOST_RETRYABLE['model-output'] = true`，
  hint 说「重跑一次」。

**判据（3 处）**：①`classifyLlmError(new LlmToolArgsError(...))` ⇒ 三格（`category`/`retryable`/`capacity`）
+ `isLlmError` 为真；②CLI 分类器 ⇒ `code: 'model-output'` 且 `retryable: true`；
③**真子进程** e2e：mock 回 `arguments: '{"command": "echo BADJSON'` ⇒ stdout 恰好一行
`{"type":"error","code":"model-output","retryable":true,…}`。
**期望值独立来源**：`retryable` 取 `HOST_RETRYABLE['model-output']`（表），e2e 断言的是载荷里那个布尔
（不写 `true` 字面量，避免「表与产物各说一套」）。
**变异 3/3 真红**：①分类表那行改成 `retryable: false`；②`isLlmError` 去掉 `LlmToolArgsError`；
③`request-step` 退回抛裸 `Error`。

**为什么不做「同轮自动重采样」**（issue #5 提的第 3 点，明确不做）：重发**不是一次纯重试**——
①流的 delta 可能已外发给用户/宿主，撤回不了，重来会让人看到两遍半截话；
②`request-step` 一次调用里掺了 usage 记账、缓存断裂归因、自校准等**副作用**，重发必须先把它们回滚，
否则账目与归因都会记两遍；③若模型**稳定**吐坏参数（同一个 tool 的 schema 太绕），自动重采样只是把
「一次失败」变成「每次都多花一次钱」。⇒ 那是**重构**（把 request 拆成「可重放的一次纯调用」），
不是小改；在那之前交给宿主按 `retryable: true` 重跑整个 run，代价与风险都写在明面上。

### 2026-10-23：新增 `truncated` 档——坏 tool 参数**是被 max_tokens 截断的**（GitHub issue #9）

**缺口的确切形状**：`model-output`（上一节）把「参数是坏 JSON」一律当成「采样抖动 ⇒ 重采样大概率就好」。
可真实事故里还有另一种成因：**输出撞到 `max_tokens` 上限被切断**（`finish_reason=length`）。
两者的症状**一模一样**（JSON 不完整），处置却相反——截断同配置重跑会在同一个位置再断一次，
让宿主按 `retryable: true` 自动重试就是**纯空转 + 重复计费**。当时唯一的区分线索是 `finish_reason`，
而我们**没落这个字段**（顺带也就无法回答「这轮答案是不是半截」）。

**做法**：
- `LlmToolArgsError` 增加 `finishReason`（解析点 `request-step.ts` 从响应里带过去）。
- 分类表新增一行 `truncated`：`retryable: false`、**`capacity: false`**。
  为什么不算 capacity：那条通道是「同 provider 换模型重发」，而这里要改的是**输出上限**（请求参数），
  换模型可能各有各的上限、同样截断。处置权交给宿主，CLI 的 hint 指向 `maxTokens`。
- CLI 侧 `CliErrorKind` 加 `truncated`，`HOST_RETRYABLE['truncated'] = false`（与 `model-output` **相反**）。
- **同时**把 `durationMs` / `finishReason` 落进 `message/assistant`（`spec/session-event.md` 演进）：
  宿主能自己看到 `length`，不必等我们报错。

**判据（5 处，含两条对照）**：①分类：`finishReason='length'` ⇒ `truncated/false/false`；
②**阴性对照**：`tool_calls` / `stop` / 缺省 ⇒ 仍 `model-output/true`（只差这一个字段，结论必须分叉）；
③CLI：`code='truncated'` + `retryable=false` + hint 含 `maxTokens`；④同①的 CLI 侧阴性对照；
⑤**真子进程** e2e：mock 新档 `truncated-tool-args`（与 `bad-tool-args` **只差** `finish_reason`）
⇒ stdout 恰好一行 `{"type":"error","code":"truncated","retryable":false,…}`。
**变异 3/3 真红**：①分类里去掉 `length` 分叉；②`HOST_RETRYABLE.truncated` 改 `true`；
③mock 的 `finish` 改回 `tool_calls`（e2e 与既有 model-output 判据一起红）。

**边界（如实登记）**：这条只覆盖「坏参数 + `length`」。**纯文本被截断**（`finishReason=length` 但
`content` 是可解析文本）现在**仍是静默成功**——我们不去猜「半句话是不是被截断」（那要靠语义判断，
猜错会天天误报）。宿主有 `finishReason` 就能自己决定要不要提示；要不要在本仓侧出声，等有真实反馈再说。
