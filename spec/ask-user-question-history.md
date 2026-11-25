# ask-user-question.md 的演进记录（2026-11 从 `spec/ask-user-question.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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

---

## 演进（2026-11-25）：**什么时候才该用**——行为模块 + 三家口径对照

**现场**（用户终端实录，`codewave/.daluo/sessions/s-1795597365348.jsonl`）：用户敲了两个字 `你很`，
模型在 TUI 里调 `ask_user_question` 弹出一个四选一菜单（读代码 / 改代码 / 跑测试 / 其他）问「你想让我
做什么」。机制上没坏（工具就是干这个的），但**一句话的对话澄清被升级成了选择题**。

**根因**：工具 description 只写「向用户提问以澄清需求/偏好/选择」，**没有任何「什么时候不该用」的约束**；
系统提示里也完全没有这个工具的引导（`PLAN_PROMPT` 只说「有提问工具时回合可以用它结束」）。于是完全靠模型临场发挥。

**三家对照**（用户 2026-11-25 明确「抄提示词不算抄」，口径按本仓判据改写成中文）：

| 来源 | 相关文字 | 位置 |
|---|---|---|
| dsh | *Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.* | `deepseek-harness/packages/bundle/base/cordis.patch.yml`（plan-mode 节） |
| codex | *Two kinds of unknowns*（可发现的事实先探索；偏好/取舍要问）+「每个问题必须实质改变计划 / 锁定假设 / 在真实取舍间选择」+「选项必须真实，不凑数」 | `codex/codex-rs/collaboration-mode-templates/templates/plan.md` |
| claudecode | 工具描述：*clarify ambiguity, understand preferences, make decisions or offer them choices*；推荐项排第一并标注；plan 模式只能问需求/方案，**不许**问「计划行不行」 | `claudecode/src/tools/AskUserQuestionTool/prompt.ts` |

**落法**（本仓）：

1. 新增按工具在场装配的行为模块 `ASK_PROMPT`（`packages/core/src/agent/system-prompt.ts`），五条：
   先只读探索；只有「用户拥有的选择」或「探索也答不出的实质歧义」才问；候选项真实/互斥/能改变下一步、
   有推荐就排第一并标「（推荐）」；**对话澄清用文本问，不要弹菜单**；计划模式下问方案不问批准。
2. `request-step` 按 `toolsList` 里有没有 `ask_user_question` 决定传 `ask: hasAsk`（无通道的入口——
   子代理 / MCP / CI——不被教「怎么提问」）。
3. 工具 description 同步收紧（只用于选择/实质歧义；能从环境查到的先查；对话澄清用文本）。

**判据**：`core/test/agent/ask-user-question.test.ts` 在**真 runner** 里读会话日志的 `prompt/system` 事件
——有通道 ⇒ 含「对话澄清不要用它」，无通道 ⇒ 不含；`core/test/agent/prompt.test.ts` 钉模块缺省不追加 +
五条口径都在。**变异**：去掉 `request-step` 里的 `ask: hasAsk` 接线 ⇒ 真装配判据红（1 failed），还原后绿。

**边界（如实记）**：这条是**提示词层**的约束，没有机械闸能证明模型一定遵守；真正的回归要靠真 LLM 冒烟
（`test:smoke`，不进 pre-commit）。本次只钉住「口径被真的发给了模型」这件事。
