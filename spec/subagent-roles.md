# 具名角色子代理（R9）：persona + 工具白名单 + 可选 model

> 来源：外部产品需求清单 `docs/daluo-base-requirements.md` 的 **R9**。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「产品暂无人使用，可进行破坏性变更，
> 但**需要文档记录**」。承接 `spec/a3-subagent.md`（子代理本体）与 `spec/tool-registry.md`
> （`child()/restrict()` 机制）。

## Problem Statement（实测）

清单原话：「5 个取证角色（日志/源码/opencode/pipeline 源码/实体），每个有固定 persona 和工具白名单
（如日志取证只需 `bash/read/grep/glob`），且**模型不能自己改**这些约束。」

本仓实测——**三条都成立**：

1. **工具面由模型自己填**：`createSubagentTool` 的参数里有 `tools: { type: 'array', items: { type: 'string' } }`
   （`subagent.ts:45`），run 里按名字过滤（`subagent.ts:59-61`）：
   ```ts
   const named = Array.isArray(input.tools) ? input.tools.filter(...) : []
   const tools = named.length > 0 && deps.subagentTools ? deps.subagentTools.filter((t) => named.includes(t.name)) : deps.subagentTools
   ```
   ⇒ 模型说"这次只要只读的"，服务端**没有任何东西**能保证它下次不说"要 write_file"。**约束不在基座手里**。
2. **`restrict()/child()` 已实现、已测、但生产未接线**：接口在 `tool-registry.ts:87`（`restrict`）与 `:93`
   （`child`），`tool-registry.test.ts` 有 5 条判据（含跨链相交）；而 `runner.ts:501` 的注释自述
   「registry.child()/restrict() 预留批5 异步 subagent 再接线」——即**至今没有消费者**。
3. **角色化配置被明文排除**：`spec/a3-subagent.md` 的 Out of Scope 原文：
   「子代理专门配置（不同 model/prompt——v1 继承主代理）」。
   ⇒ 今天子代理继承主代理的 `llm`（`runner.ts:514`）与提示词，**没有任何 per-角色 差异化**。

## Solution

`RunInput` 增可选 **`subagentRoles`**（装配方声明；基座**一个内置角色都没有**）：

```ts
export interface SubagentRole {
  name: string                        // 角色名：**模型唯一能选的东西**
  persona: string                     // 固定人格/职责 → 子代理的 extraSystem
  tools: readonly string[]            // 工具白名单（**名字**，不是 Tool 实例）
  model?: string                      // 可选：这个角色跑在别的模型上
}
```

**模型面**：`subagent` 工具的参数增 `role`（`enum` = 声明的角色名，描述里带每个角色的 persona 摘要）。
**声明了角色 ⇒ 不再暴露 `tools` 参数**（不给模型一个用不了的旋钮）。

**工具面**：每个角色一层 `registry.child()` + `restrict(...)`，用 `list()` 取结果——
**这就是把已实现未接线的机制接上**。

**persona / model**：前者进子 run 的 `extraSystem`，后者走 `input.llm.withModel(model)`
（与议事会"约束/审查席位换模型"同款先例，`runner.ts:629`）。

**装配期 fail loud**（"写了但不成立"的声明一律炸）：角色名空/重名、`persona` 为空、`tools` 为空、
`model` 为空串、**白名单里有装配目录里不存在的名字**。

## 决策（含「为什么不是另一种写法」）

**决策 1：基座不内置任何角色。** 五个取证角色是**产品的领域知识**（它才知道"日志取证"要什么 persona），
基座给的是**声明接缝**。这同时是 R19 的边界（业务语义不进基座）。判据里用的角色名全是测试自己造的
——**基座源码里没有任何角色名字面量**（这条由"角色是数据"结构性地成立，不是靠自觉）。

**决策 2：白名单写**名字**，不写 `Tool` 实例。** 声明式（产品不必持有工具实例，也不必与基座的装配顺序
耦合）；代价是"名字写错"必须当场发现 ⇒ 装配期逐名核对，**缺一个就抛**并列出可用名字，
**不静默少给**（少给一个工具，模型只会觉得"这工具怎么不能用"，离现场很远）。

**决策 3：声明了角色 ⇒ 模型传 `tools` 就 **fail loud**（不是静默忽略）。**
这正是 R9 那句「模型不能自己改这些约束」的落点。静默忽略看起来更"宽容"，但它让模型**永远学不会**
这个参数没用——它会一直传、一直以为生效。报错把这件事说清楚（"这个参数在声明了角色时不存在；
请用 `role` 选角色"）。（schema 里也已经不暴露它；run 里再拦一道，因为模型会幻觉出参数。）

**决策 4：收窄走 `child()` + `restrict()`，不用"手工过滤数组"。**
两者当场等价，但语义不同：`restrict` 是**跨祖先链相交**（`tool-registry.ts:53,75`），
将来父层加一层 restriction（异步 subagent 的作用域收窄）时，角色工具面会**自动**被再削一层，
不必回来改这里。手工过滤数组则会在那天悄悄"越过"父层限制。

**决策 5：工具来源是装配目录（`input.tools`），不是整张运行期注册表。**
运行期注册表里有 `subagent` / `workflow` / `verify_work` 这些**工厂工具**（`runner.ts:526-597`，
注册在角色解析之后），把 `subagent` 下发给子代理会**破掉单层防递归**（子 run 的
`registerMany(input.tools)` 会把它当普通工具注册，见 `runner.ts:485`）。
用装配目录做来源，**不需要一份"不可下发"黑名单**——硬编码枚举正是本仓要消灭的形态
（`CLAUDE.md` 背离清单第 1 条）。

**决策 6：persona 走既有的 `extraSystem`，不新开提示词通道。**
提示词的分层与顺序是 **R18** 的事（清单里的另一条）；本片只把 persona 送进去，
不去动 `assembleSystemPrompt` 的段序——两件事混做，两件都做不透。

**决策 7：不声明角色 ⇒ 现状逐字不变**（`tools` 子集仍可用）。
这不是兼容层，是"功能没开就不存在"（同 `opts.routes` / `ui: false` 的先例）；
判据里有一条专钉这个"零改动"。

**决策 8：角色管的是**装配目录**，基座脚手架工具不受角色控制（**实测后写下来的边界**）。**
角色白名单是在 `RunInput.tools`（装配目录）上收窄的；而 runner 对**每一次** run 都会挂上
脚手架工具——`task_list` / `todo_write` / `declare_unverifiable` / `enter_plan_mode` / `exit_plan_mode`
（`runner.ts:730-748`，与角色无关）。所以子代理的工具面 = **角色白名单 ∪ 脚手架**。
**为什么不做成"字面白名单"**：那要把这五个工具**逐名列进例外表**（硬编码枚举，正是本仓要消灭的形态），
且它们**都不是产品能力**（不改文件、不起进程、不碰网络；`todo_write` 只写自己的日志）——
一个"只读角色"拿不到 `write_file`/`bash` 才是这条约束的实质。
**这条是判据跑了才发现的**：第一版判据写的是"子代理工具面 == 角色那套"，实际跑出来多出五个脚手架
——**先把它写成决策，再改判据**（而不是把判据改宽了事）；判据现在**显式断言脚手架在**，
"写下来才叫边界，没写下来就是漏洞"。

## 破坏性变更（逐条）

1. `RunInput` 增 `subagentRoles?`（可选，不传零改动）。
2. `SubagentDeps.runSubagent` 的入参增可选 `llm?` / `extraSystem?`（`subagent.ts` 的 DI 契约；
   既有调用方不传即零改动）。
3. `createSubagentTool` 的 `SubagentDeps` 增可选 `roles?: readonly ResolvedSubagentRole[]`。
4. `spec/a3-subagent.md` 的 Out of Scope 那条「子代理专门配置（不同 model/prompt）」**作废**，
   改为指向本文件（同 commit 同步）。

## Out of Scope（本片不做）

- **R11 并发上限与队列**：角色解决"给谁什么工具"，不解决"同时跑几个"（那是另一条成本红线）。
- **R18 提示词注入顺序**：persona 只是 `extraSystem` 的一个调用方。
- **角色 × 异步子代理的持久化**：`run_in_background` 路径**同样**用角色的工具面/persona/model
  （本片已接线并有判据），但不做"后台任务记住它是哪个角色"的额外元数据。
- **角色名与角色模型不进事件日志**（如实记的边界）：`subagent/start` 只有 `subagentId` + `task`，
  没有 `role` / `model` 字段。加字段要动事件契约（R25 的词表纪律：改它必须先改 spec + 测试），
  而本片的需求是**约束机制**、不是"审计这次是哪个角色"——所以**不做**，并把边界写在这里：
  今天从日志**看不出**某次子代理用的是哪个角色/模型（装配方在自己的声明里知道）。
  **一处曾经的死代码**：本片第一版往 `annotate` 里多带了个 `model`，而 zod 对未知键**静默剥掉**
  ⇒ 看着记了、其实没记（活体验收时 `model=undefined` 才暴露）。已删，并把理由写在代码注释里。
- **persona 不落日志**：`extraSystem` 走的是**动态 context 注入**（per-request，与 `REFERENCE_PROMPT`
  同款，本来就不持久化）——所以从子会话日志里**看不到** persona。它是"发给模型的请求"的一部分，
  判据从**请求体**钉（装配层），活体脚本不覆盖这一条（如实说明，不假装验过）。

## 判据与验证（全部实红过）

**13 条判据**：DI 层 10 条（`subagent-roles.test.ts`）+ 装配层 3 条（`subagent-roles-wiring.test.ts`）
+ 服务端接缝 2 条（`packages/server/test/subagent-roles-server.test.ts`）。

- **DI 层**：白名单解析成工具集（白名单外的一个都不给）；装配目录里没有的名字 ⇒ **抛**（含"可用"清单）；
  五类声明错误（空名/重名/空 persona/空白名单/空 model）各自抛；**决策 5**——工厂工具不在目录里时
  角色拿不到它（拿 `subagent` 试，装配期就抛）；按名选角色时**子代理拿到的工具面 = 角色白名单**
  （模型自己传的 `tools` 不算数）；`role` + `tools` 同给 ⇒ error 且**不跑子代理、不落 start**；
  自造角色名 ⇒ error；角色的 `model` 真的传给了子 run；**决策 7**——没声明角色时老路逐字不变
  （`tools` 子集仍生效）；schema 的 `role.enum` 由声明生成、声明了角色就不暴露 `tools`。
- **装配层（钉被消费的那份数据）**：子代理**发给模型的工具清单**里白名单外的目录工具一个都没有
  （`write_file`/`grep` 都不在）、脚手架仍在（决策 8）、`model` 换成了角色的、**persona 在子代理这次请求里**
  （且主代理那次没有）；角色没声明 model ⇒ 继承主代理；坏白名单 ⇒ 整轮起不来。
- **服务端接缝**：`DaluoServerOptions.subagentRoles` 好声明跑得通；坏声明经 HTTP ⇒ 500 且消息里带
  那个不存在的工具名（证明这条选项**真的到了 runner 的装配期**，不是被吞掉）。

**变异 11 处，全部真红**（`.scratch/r9/mutate-r9.mjs`；还原后逐字节一致、基线退出码 0；
脚本还检"红得不对"）：角色工具面不用白名单 / 收窄不走 `restrict` / `role`+`tools` 不报错 /
自造角色名悄悄回退到第一个角色 / model 不传 / persona 不传 / 不校验白名单存在性 / 不校验重名 /
runner 不换模型 / runner 不解析角色 / 角色路径下 schema 仍暴露 `tools`。

**一处变异逼出来的真问题（已修，不是记一句了事）**：第一版 `resolveSubagentRoles` 的最后一跳写成
「`层.list()` 里按 `r.tools` 逐个 `find`」——那样把 `restrict(...)` 删掉**结果一模一样**，
于是"用 `restrict()` 落地"只是句装饰话（判据也测不出差别）。改成 `const tools = 层.list()`
（收窄真的由 `restrict` 承担）之后，删掉它 ⇒ 目录里白名单外的工具与工厂工具全冒出来 ⇒ 变异②真红。

**活体验收（真模型 + 真 runner，`.scratch/r9/live.mjs`）5/5**：主日志 `subagent/start` + `report` 成对；
子会话日志里**真的出现**被读文件的内容（角色的 `read_file` 跑通）；子会话无工具报错、无"未注册工具"；
主回复把子代理读到的内容带回。**persona 与 model 两条活体不覆盖**（只在请求体里可见），
由装配层判据钉住——如实说明，不假装验过。

## 演进：工具调用级 guard 三件**都已在**（`P1-54` 取证，2026-10-21）

条目原话「现在权限是三档粗粒度，无法表达『同工具参数违规就拦』」（H#14）。取证后三件分头成立：

- **入参校验**：`tool-dispatch` 的执行段 innermost 用 `parametersToZod(tool.parameters).safeParse`
  校验入参，不合规直接 `参数校验失败：<issues>`（同一条实现也被「改写输入」那条路径复用——
  **不抄第二套**）。所以「模型传错参数」不会进 `tool.run`。
- **角色白名单**：`SubagentRole.tools` 是**装配期动作**，白名单里出现装配目录里没有的名字**直接抛**；
  关键在「模型不能自己填」——改前 `tools` 是模型自述，现在模型**只能按名选角色**（R9 的立条理由就是
  「这次只要只读工具」曾是模型的自述）。判据钉住：删掉 `restrict` 那一步 ⇒ 白名单外的工具全冒出来 ⇒ 红。
- **规则链**：`permission.rules`（`agent/permission-rules.ts`）支持 `{action, tool, prefix?}`，
  两条硬纪律——**deny 优先**（严者胜，不是 first-match，免得书写顺序决定安全语义）与
  **判不准就不命中**（分词有歧义 / 多段命令 / 多路径工具只覆盖一半 ⇒ 当没命中，宁可多问一句）。
  它挂在 `policy.ts` 的 `问()` 收口上，**撬不动任何 `deny`**（硬墙优先）。

**真正缺的是「表达力」，而那是 `P1-04` 的面**：规则只能匹配「命令 token 前缀 / 路径前缀 / 整工具」，
表达不了「这条 bash 里任意位置出现 `--force`」。加中缀/正则维度要先回答「怎么写才可解释、
怎么自证会红」，归 `P1-04` 的命令策略语言化，不在这条里重复造。
