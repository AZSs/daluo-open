# Agent 平台架构原则（五条）

> 状态：**accepted（2026-12-04 立）**。定位：**判据文档**，不是设计片 —— 每条原则给「怎么算做到」、
> 本仓现状（带出处）与「暂不建但必须记账」的补齐条件。
>
> 与 `CLAUDE.md` 三原则的关系：三原则管**内核怎么造**（事件日志 / 决策点 / 声明式编排）；
> 本文管**系统怎么划边界**（模型 vs 外壳、编排 vs Runtime、状态 vs 实例、自主性 vs 权限、运行 vs 证据）。
> 两者不冲突也不重复：本文原则三、二、一在 daluo 内核上的具体形态，就是那三条。
>
> 这份文档**本身也被闸盯着**（`npm run check:principles`）：五条原则标题齐、每条至少一条【闸】/【落地】判据、
> 正文的未建标记与「未建清单」表**双向穷尽**、点名的 `spec/*.md` 不许是死链 —— 写回散文或漏记账会变红。

## Problem Statement

Agent 系统的失败很少来自「模型不够强」，多来自**边界错配**：

- 用 prompt 补偿某个模型的缺陷，模型换代后补偿失效，没人知道那条 prompt 是为谁加的；
- 把编排逻辑写进宿主（CLI / server / 桌面壳），换运行时就只能重写任务；
- 状态留在进程内存里，换个进程、换台机器，任务就找不回来；
- 工具、网络、凭证随需求增长，影响半径跟着涨，边界却还停在第一天；
- 没有轨迹，版本变好变坏都只能靠感觉，出了问题也复现不出来。

这五条不是宣传语，是**评审新能力时能问出具体问题**的判据。

判断标准一句话：**凡被授予的自主性，都必须有与之匹配的边界、证据和验证手段；暂不需要的能力可以不建，但必须写明在什么条件下补齐。**

## 怎么读：判据的四种强度

| 标记 | 含义 |
|---|---|
| 【闸】 | `npm run check` 里真跑的机械检查，违反即红 |
| 【落地】 | 实现存在、有测试，但没有专门的一道闸 |
| 【评审】 | 只有人能判，写成问题清单而不是断言 |
| 【未建】 | 如实记账：现在没有，写明触发条件 |

四种强度分开标，是因为「文档里写着」与「系统强制」是两件事。把评审项打扮成闸，比缺闸更糟。

## 原则一：Model 与 Harness 解耦

**原则**：模型是可替换的认知核心，Harness 是与任务、环境、组织要求相关的工程外壳。二者在**实现上**
不绑定，在**评估上**必须绑定 —— 模型升级可能让某些补偿性 prompt、工具或循环控制失效，所以要和 Harness
一起评，但不能写死在一起。

**判据**

1.【闸】模型/协议差异只允许出现在 `packages/core/src/llm/`。实测（2026-12-04）：
   `grep -rnE "'(anthropic|openai)'" packages/core/src --include=*.ts | grep -v '^packages/core/src/llm/'` **零命中**。
   协议归一化（`packages/core/src/llm/protocol-anthropic.ts` 与 `client.ts` 的 OpenAI 兼容分支）是唯一收口。
   这条由 `npm run check:principles`（`scripts/check-principles.ts`）机械复核：全量扫 `packages/core/src` 的
   **带引号协议字面量**，落在 `llm/` 之外即红。
2.【落地】模型选择是数据不是代码：agent 档 `packages/core/src/agent/profile.ts`（档里含模型）+
   会话属性事件 `session/model-changed`（`packages/core/src/session/event/schema.ts:628-636`，fold 投影出
   `state.model`，派生规则是「某条事件生效的模型 = 它之前最后一条 `session/model-changed`」）。
3.【评审】补偿性机制必须写清「补偿哪个模型的哪个缺陷」：压缩提示 `packages/core/src/session/compact-prompt.ts`、
   文本循环 `packages/core/src/session/scheduler/steps/text-loop.ts`、重复提醒 `packages/core/src/agent/repeat-reminder.ts`、
   doom-loop 阈值 `packages/core/src/agent/doom-loop.ts`。
4.【未建】补偿性 prompt 的模型归属标注：把「这条 prompt 补偿哪个模型、哪个缺陷」做成可机械检查的标注
   （现状：上面这些模块**不记补偿对象**，模型换代时只能靠人回忆哪条 prompt 是为谁加的）。

**反例**：在 `agent/policy.ts` 或 steps 里写 `if (model.startsWith('gpt-'))`；把某家模型的 tool-call 方言
写进编排；把「只有模型 A 才需要」的补丁留在主 prompt 里且不带标注。

**补齐条件**（满足其一就动手）：① 模型升级后出现「同一任务明显变差」；② 新增一家协议方言；
③ 任何补偿性 prompt 的上线。

## 原则二：编排层与 Runtime 解耦

**原则**：编排层定义 agent 如何思考和行动；Runtime 定义任务在什么资源和故障条件下持续运行。分开，
才能在不重写任务逻辑的前提下换托管/自托管，也才能在 Runtime 换进程、节点或区域时恢复同一任务。

**判据**

1.【闸】层序闸 `scripts/architecture-policy.json` + `scripts/check-architecture.ts`（`npm run check:architecture`）：
   `core`（编排）**禁止**依赖 `server`/`cli`/`desktop`（Runtime 宿主）；严格下行，同层也算越界。
   这条把「解耦」从约定变成机械阻力 —— 想偷懒让编排直接调宿主，闸会红。
2.【闸】主循环里只有 Step，没有硬编码分支：`packages/core/src/session/scheduler/steps/` 下
   `overflow.ts` / `text-loop.ts` / `repeat-guard.ts` / `wait.ts` / `plan-guard.ts` 各自独立，
   调度器 `packages/core/src/session/scheduler/scheduler.ts` 只负责步进。
3.【落地】换进程能续同一任务：事件日志重放 `packages/core/src/session/replay.ts` + 恢复
   `packages/core/src/session/recovery.ts`；会话目录由 core 统一解析（`packages/core/src/session/project-paths.ts`），
   cli 与 server 打开的是同一份 JSONL —— server 侧同样经 `EventLog.restore` 读盘
   （`packages/server/src/chat-routes.ts:408`）。
4.【评审】新增 core 代码需要宿主能力时走**注入面**，不直接 `process.*`：先例记在
   `scripts/architecture-policy.json` 的 notes（`RunInput.autoExtract`、`teamAssembly`、`LspAssemblyInput` 都是
   「内核管何时、引擎管怎么做」的接缝反转）。
5.【未建】「可切换托管/自托管 Runtime」的契约：现状只有本地进程（cli）与 server 进程内执行，共用 core 的
   runner，但**没有** Runtime 接口。触发条件：出现第二类执行宿主（远端 worker / 容器），或要求任务在
   Runtime 迁移后继续 —— 届时应先落 Runtime 契约（任务描述 + 恢复点 + 幂等语义），再换实现。

**反例**：steps 里 `process.exit`；编排代码直接 `import` 宿主模块；用环境变量决定编排分支（env 读取应
收在装配层，且可被替换）。

## 原则三：状态外置，执行实例可替换

**原则**：会话、计划、待办、工具结果、工作区、记忆、制品不应只存在于模型上下文或某个 Runtime 的内存里。
持久事件、Checkpoint、外部工作区是长任务恢复与分布式运行的前提。

**判据**

1.【闸】「能不能从日志重放重建」是唯一区分标准，且必须**逐条声明**：`spec/in-process-state.md` ——
   模块级可变绑定要进 `packages/core/src/session/in-process-state.ts` 的注册表，守卫测试每次 `npm test` 都跑；
   豁免的成立条件是「删掉它能从日志重算出来」（`EventLog` 的 `foldSession` 等价性有测试钉住）。
2.【闸】无第二真相：依赖方向守卫（`spec/no-second-truth.md`）+「删掉它会不会丢信息」（`spec/derived-index.md`）。
3.【落地】工作区外置 + 变更前打点：`packages/core/src/workspace/snapshot.ts`、
   `packages/core/src/workspace/mutation-checkpoint.ts` —— 快照记的是「**变更之前**的磁盘」，
   打在之后就没有回退语义（该模块头注记了这个想反就整件事没意义的地方）。
4.【落地】计划/目标/待办进日志：`plan/mode`、`goal/set`、`todos` 都是事件，fold 投影（`packages/core/src/session/fold.ts:680-681`），
   compaction 不触碰（`spec/goal.md`、`spec/plan-mode.md`）。
5.【未建】分布式工作区：现状单机磁盘 + 单写者锁 `packages/core/src/session/writer-lock.ts`。
   触发条件：多 Runtime 并发写同一工作区，或工作区要移到远程 —— 先落「工作区身份 + 写者租约」契约。

**反例**：把「用户已确认的计划」只放在工具返回值或模型上下文里；把后台任务当跨 run 真相读
（`spec/bash-background.md` 明写它只是原则①豁免的进程内运行态）；新加一个 `let cache = new Map()`
却不进注册表。

## 原则四：自主性必须与权限和可验证性匹配

**原则**：工具、网络、数据、凭证越多，影响半径越大。边界要由最小权限、短期凭证、出站控制、Sandbox 隔离、
结果校验、高风险审批**共同**建立 —— 任何单层都不够。

**判据**

1.【落地】三层正交、各管一段：策略 `packages/core/src/agent/policy.ts`（允许与否）、隔离
   `packages/core/src/agent/tools/sandbox.ts`（OS 强制）、审查 `packages/core/src/agent/guardian.ts`。
   `spec/sandbox.md` 状态行逐字写明「policy（决策层）与 sandbox（隔离层）正交」。
2.【落地】隔离的**可用性靠探针，不靠平台猜**：`packages/core/src/agent/tools/sandbox.ts` 头注记了
   「假保护」这种失效形态（装了 bwrap 但起不来 ⇒ policy 以为有隔离而命令裸跑），`platformSandboxKind()`
   （`sandbox.ts:490`）输出「有没有真强制」而不是按平台名推断。
3.【落地】授权是对象、可撤销、带来源：`spec/authorization.md`、`spec/permission-provenance.md`；
   最小权限落在工具白名单 `packages/core/src/agent/tool-allowlist.ts` + 档 `packages/core/src/agent/profile.ts`。
4.【落地】凭证面收敛：`packages/core/src/agent/env-scrub.ts`（子进程环境清洗）、
   `packages/core/src/agent/credential-paths.ts`（敏感路径）、`packages/core/src/agent/escalation.ts`（提权）。
5.【落地】「可验证」不等于「退出码 0」：`packages/core/src/agent/false-green.ts` 把 `exit 0 + 0 passed`
   判为 `declaredFalseGreen`，**永不 passed** —— 闸比缺口本身更糟的那种形态，已有专门判据。
6.【评审】高影响动作必须有结果校验点：动作前有边界（权限/隔离），动作后有证据（diff / 测试 / 探针输出）。

**已知缺口（如实记账）**

- 【未建】**非 macOS 的 OS 级隔离**：Windows 无平台沙箱（`platformSandboxKind() === 'none'`，只有 policy），
  Linux `bwrap` 分支只有纯函数单测、未真跑隔离（`spec/sandbox.md` 状态行）—— 二者是同一条缺口：macOS 之外没有真强制。
- 【未建】**短期凭证**：现状是环境清洗 + 路径屏蔽，**没有签发/过期语义**。触发条件：接入外部系统凭证（云 API、数据库）。
- 【未建】**出站控制**：只有 macOS seatbelt 的禁网，**没有按域名的出站白名单**。触发条件：需要细粒度外呼控制。

**反例**：审批通道不可用时默认放行（本仓取向相反：`ask` 无通道 ⇒ fail-safe deny）；工具面扩张却不重估
blast radius；把「文档允许」当「系统强制」。

## 原则五：可观测、安全和评估是运行前提

**原则**：输出取决于模型 × 编排 × 工具 × 上下文 × 预算 × 环境的组合。不记轨迹，既定位不了问题，
也复现不了评估，更证明不了版本改进。

**判据**

1.【落地】轨迹是**事件的派生投影**，不是第二份埋点：`packages/core/src/session/trajectory.ts`、
   `packages/core/src/session/trace-tree.ts`；`spec/trajectory.md` 明写这个定位。⇒ 原则五与原则三共用
   同一份真相，不存在「埋点数据与日志对不上」。
2.【落地】一次 run 能从日志回答「用了什么」：模型（`session/model-changed`）、usage
   （assistant 事件的 `usage` 字段，`packages/core/src/session/event/schema.ts:353`）、工具调用与结果（事件流）。
3.【落地】可重放是评估的地基：`packages/core/src/session/replay.ts`（`spec/session-replay.md` 把它定位为
   「会话真相的端到端验收」）。
4.【落地】评估有基线：`spec/eval-harness.md`（判据来源是盘上的日志，不是 runner 的内存）、
   `eval/suites/`、`npm run eval`。
5.【评审】可观测**默认关闭**是有意取舍：`spec/observability.md` 的 OTel → Langfuse 默认关闭、默认不上传
   正文、失败不影响 run。张力如实记：这意味着「可观测」在部署上不是强制的；补偿是本地 JSONL 永远开、
   trace 可从日志重算。
6.【未建】prompt 版本指纹：事件里没有 prompt 版本标识（`grep -rnE "promptVersion|systemPromptHash|promptHash"
   packages/core/src packages/server/src` 零命中，2026-12-04）。触发条件：出现「同一输入两次结果不同，
   需要归因到 prompt 改动」。

**反例**：只有 `console.log` 没有结构化轨迹；评估只记「通过/不通过」不记模型与提示版本 ⇒ 两次结果不可比；
把上报失败当 run 失败（本仓取向相反）。

## 五条合起来用：新能力评审清单

任何「给 agent 加能力」的改动，提交前逐条回答：

1. 它让模型更像可替换件，还是更深地绑进某一家？（原则一）
2. 它引入的宿主依赖是注入面，还是直接 `import` / `process.*`？（原则二）
3. 它新增的状态是 fold 派生的，还是进程内豁免？后者进注册表了吗？（原则三）
4. 它扩大了 blast radius 吗？对应的权限 / 隔离 / 凭证边界与校验手段各在哪？（原则四）
5. 出错时只靠轨迹能复现吗？哪个事件或字段承担这个证据？（原则五）
6. 本次不建的部分，触发条件写清了吗？（五条共同）

## 未建清单与触发条件

| 能力 | 现状 | 触发条件 |
|---|---|---|
| 可切换 Runtime 契约 | 只有本地进程与 server 进程内执行，共用 core runner（原则二·5） | 出现第二类执行宿主，或要求 Runtime 迁移后续跑 |
| 短期凭证 | 仅环境清洗 + 凭证路径屏蔽（原则四·4、已知缺口） | 接入外部系统凭证 |
| 出站域名白名单 | 仅 macOS seatbelt 禁网（原则四·已知缺口） | 需要细粒度外呼控制 |
| 非 macOS 的 OS 级隔离 | Windows 只有 policy（`platformSandboxKind() === 'none'`）；Linux `bwrap` 只有纯函数单测（原则四·已知缺口） | 出现 macOS 之外的 Windows / Linux 生产用户 |
| 分布式工作区 / 写者租约 | 单机 + 单写者锁（原则三·5） | 多 Runtime 并发写同一工作区 |
| prompt 版本指纹 | 事件有模型与 usage，无提示版本（原则五·6） | 需要把结果差异归因到提示改动 |
| 补偿性 prompt 的模型归属 | 模块不记补偿对象（原则一·3） | 下一次模型升级 |

## Out of Scope

- **不引入新的编排框架，不自研 Runtime**：本仓 Runtime = 进程 + 事件日志，够用即止。
- **不做多租户 / 云端调度**：出现真实需求前不铺空壳（`CLAUDE.md`「不铺空壳」）。
- **本文不是「所有能力都要建」的清单**：不建也是合规，前提是写清触发条件 —— 这正是这份文档存在的意义。
- **不做与具体模型供应商的能力对齐**：那是 `spec/agent-parity-roadmap.md` 的面。
