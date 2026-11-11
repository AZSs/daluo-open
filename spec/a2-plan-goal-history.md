# a2-plan-goal.md 的演进记录（2026-11 从 `spec/a2-plan-goal.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进（提示词审计 prompt-pass，commit 见 TODO）


- AGENT_SYSTEM_PROMPT 增三层行为引导（防 shell 裸干 + 新机制用法）：
  ① 工具选择偏好：glob/grep/read_file/edit/write_file 专用，明确禁 cat/head/sed -i/find/ls/rg 代替；bash 仅执行/测试/验证；
  ② 结果预算续读：超限 `<persisted-output>` stub 用 read_file 读其路径续完整，勿重复跑大命令；read 同窗「内容未变」引用上文；
  ③ 文件门行为：path 绝对路径、read 大文件 offset/limit、write/edit 先 read_file、文件已变化先重读、小改优先 edit。
- 保留执行纪律（真实测试验证 / 自主分步 / error 不盲目重试）。
- 工具 description 补齐绝对路径/offset/先读约束。断言测试 `test/agent/prompt.test.ts` 6 例锁定关键引导词，防回归。

## 演进2（系统提示词分层组装，commit 见 TODO）


- L1 从单条平铺字符串拆为 `agent/system-prompt.ts` 分层：**core（角色+执行纪律，恒在）+ 可装配行为模块**
  （tool-preference / result-budget / file-gate，各自独立文本可单测、可开关）+ memory 模块 + 可选 **per-run task 附加**。
- request step 用 `assembleSystemPrompt({ memory, task: ctx.extraSystem })` 组装；`RunInput.extraSystem` 提供会话级指令注入点
  （如「只改文件不跑命令」/角色约束）。默认 `AGENT_SYSTEM_PROMPT = assemble({})`（兼容导出）。
- 行为语义不变（此前 prompt-pass 的引导逐字保留进各模块）；prompt.test 增组装用例 3（模块开关/内存/任务注入）。

## 演进3（静态/动态上下文对齐 claudecode，commit 见 TODO）


- **静态 system 前缀不漂**：会话级指令（原 task/extraSystem）**移出 system**——system = core+行为模块+memory（会话内字节稳定，prompt-cache 友好）；对齐 claudecode「运行位不进静态前缀」。
- **动态 context 块（agent/context-block.ts）**：会话指令/附注作为独立 `role:user` 块（`[context:kind]` 标记、单块 4000 字符预算、截断提示）**前置到当前 user turn 之前**，对齐 claudecode attachments 挂最近 user 停止点后的次序；纯进程内组装，不落事件日志。
  **只在首轮注入**（末条=本轮 user prompt）：tool 循环后续轮末条是 assistant/tool，重复注入会灌批 token 且把块错落到 tool result 后（被误读为新 user 指令）。`injectUserContext` 前插到「最近的 user 消息」之前（末条非 user 时回溯，不 push 末尾）。
- request step：预算压缩循环后注入（动态块不计历史预算）；`RunInput.extraSystem` 语义 = 会话指令（走动态块，非 system）。
- prompt.test：assemble 不再含 task + context-block 构造/注入/截断 3 + 集成断言（system 不含指令、块前置 user、日志无此块）。参考：claudecode 静态段 cache_control 语义 + 动态全走 user 附件。

## 演进4（动态 context 多 part：date/workspace/自动相关记忆，commit 见 TODO）


- 动态块扩展为多 part（ContextPart）：`date`（会话起点锚定，跨轮稳定在 system 外）→ `workspace`（cwd/gitStatus 快照）→
  `memory`（自动相关记忆：以当前提问为 query，经装配方注入的 MemoryLog.recallRanked 取 top-N）→ `session-instruction`（extraSystem 会话指令）。
- runner `RunInput.env`（date/cwd/gitStatus）+ `RunInput.autoRecall`（{store, limit}）；chat/run 默认接线：date 自动锚定、cwd 传入、项目记忆 store 自动召回。
- 自动记忆只命中「整句子串」仍是限制（claudecode 用 LLM side-query 挑相关记忆）——记 v1 取舍，后续可换 side-query/词元召回。

## 演进5（自动记忆会话预算/去重/重置 + context_management 决策）


- 自动相关记忆加会话治理：跨轮去重（chat 共享 memorySession：injected Set + used 计数）、会话累计上限 MAX_AUTO_MEMORY_SESSION_FACTS(20)、compaction 后重置（可再 surface，对齐 claudecode「清 transcript → 计数归零」）。
- **决策：不做 Anthropic context_management 兼容/双协议层**。理由：`context_management` 是 Anthropic Messages API 服务端缓存就地裁剪能力，OpenAI chat.completions 协议与当前 deepseek hub 端点无此服务端语义；引入兼容层既无真实端点可验（违反「不铺空壳/要真跑」）也非复用收益。其目标（上下文卫生 + 前缀稳定）由本地机制达成：结果预算（A/B 落盘 stub）+ 发送前 token 预算 summary 压缩 + 静态 system 前缀不漂 + 动态块带预算。

## 演进6：`verify_work` 的真跑成本观测（2026-09-15）——**验证尾巴比产出本身贵**


站点编排那次真跑（1 次 run 产出 5 页文档）留下的实测账（每个数都来自会话日志的 `message/assistant.usage`）：

| 阶段 | 墙钟 | 说明 |
|---|---|---|
| 读任务书 + 建代码图 + 声明 `workflow` | 1.6 分 | |
| `workflow` 本体（4 章并行 + 总览 join） | **65.4 分** | 长尾是 `ch03`（39 分 / 184 轮），其余 16–26 分 |
| **闸 + 三轮验证 + 修复** | **67.6 分** | **比产出本体还长** |
| 合计（主会话） | **135 分** | 该 run 全部会话 prompt 合计 **135M token** |

### 三次验证的实况（取证：主日志 seq 53/237/239 + 三个验证者会话日志）

| # | 派发 | 墙钟 | 轮数 | 结果 |
|---|---|---|---|---|
| 1 | 04:35:56 | 16.1 分 | 82 | `falsified`（真抓到了缺陷） |
| 2 | 05:12:34 | 30.7 分 | 137 | **被 provider 400 打掉**（`reasoning_content`，见 `spec/llm-transport.md` 演进3）——整轮白烧 |
| 3 | 05:43:17 | 37+ 分 | 137 | 父级日志在此冻结；验证者仍在跑，被外层终止（无结论落盘） |

**实测到的三件事**（先记事实，再记缺口——这三条此前我记错过一次，见下方「更正」）：

1. 三次是**串行**的，每次 `verify_work` 都**阻塞父级**直到验证者跑完（16 + 30.7 + 37 ≈ 84 分钟父级在等）。
2. 三次的 claim 文本**各不相同**（307 / 240 / 219 字符）——不存在「一模一样的两次验证」。
3. 验证者**没有上限**：单次 82–137 轮、16–37 分钟，父级全程看不到它在做什么（嵌套运行不转发进度回调）。

### 三个真缺口（都在「验证」这一侧，不是环境问题）

1. **无上限**：验证者吃满子代理缺省（200 轮）也没有父级可见的成本/时长——而它是**阻塞式**调用，
   等价于父级被挂起半小时且屏幕上没有任何动静。⇒ 需要验证者自己的预算 + 成本回显 + 进度转发。
2. **结论不是结构化的**：验证者在日志里**完全不可见**（没有 verify 事件类型），完成门靠**子串匹配**
   工具结果里的 `独立验证结果：verified` ⇒ 与「事件日志是唯一真相」这条原则不相称，且**可被伪造**。
3. **缺「主体 ↔ 结论」关联**：结论里不含被验证产物的任何指纹，于是「同一主张、同样内容」再问一次
   只能重跑（当前实测无重复，但这是**机制缺失**而非运气：没有任何东西阻止它重复）。

### 判断（不做过头）

- 独立验证**值这一次**：它把闸绿的那版证伪了（153 个 `<pre>` 只有 117 逐字一致、2 块印着源码里没有的行、
  2 块被 HTML 吞字）——这类缺陷静态闸当时看不见。**故不因「慢」就砍掉它**。
- 落地方案见 **A2b-6**（下方）：验证者预算（默认 60 轮 / 10 分钟，可放宽）+ 结构化 `verify/verdict` 事件
  （完成门改读字段）+ 同主体去重与复用 + 嵌套运行进度转发。

> **更正（2026-09-15，同日）**：本节初版把主因写成「**同批并发两个一模一样的验证**、157 块复算做了两遍」——
> **两处都错**。取证结论：三次**串行**（seq 53/237/239，各自阻塞父级）、claim 文本三次都不同、
> 30.7 分那轮是**被 provider 400 打掉**而非重复劳动。错因是我只看了「父级最后两次调用都是 verify_work」
> 就推定为同批并发、且按「都在验 <pre> 逐字一致」推定 claim 相同——**又一次按印象下结论**。
> 保留此更正：下次报「重复/浪费」前必须先取证调用时序与文本。

### A2b-6 落地：验证者「有界 · 可见 · 结构化」（2026-09-15）

三件事一起做，针对上面三个缺口（**顺序即优先级**）：

**1. 有界 + 可见（墙钟主因）**
- `DEFAULT_VERIFY_BUDGET = { maxTurns: 60, maxDurationMs: 10 分钟 }`（`spec/budget.md` 决策 7）——
  比子代理紧，因为验证者是**阻塞式**调用（它跑多久，父级就等多久）。
- 放宽：`RunInput.verifyBudget` / `DALUO_VERIFY_MAX_TURNS` / `DALUO_VERIFY_MAX_MINUTES`。
- **截断不算通过**：撞上限 → 工具侧把 verdict 降级 `inconclusive` + 如实写明「未跑完 + 旋钮名」，
  事件里记 `stopReason`。只有跑完的验证才有资格说 verified。
- 成本回显：轮数与 token 账进结果文本尾部（`…；12 轮 · prompt 34k / completion 2k tokens`）与事件
  （`turns` / `usage`）。`RunOutput` 也补了 `turns`/`usage`（多数派收益：父级能看见任何子运行的成本）。
- 指引层（与图检索同一套路）：`buildVerifierPrompt` 把预算写进 brief，并说明「**优先自写脚本一次覆盖全部**、
  抽检挑最可能出错的、宁可靠近缩小范围的可靠结论」。

**2. 结构化结论**（`spec/session-event.md` 演进加入 `verify/verdict`）
- 完成门改读**事件字段**：`type === 'verify/verdict' && verdict === 'verified' && seq > 最后一次改动`。
- **行为收紧（唯一一条）**：工具结果文本里的 `独立验证结果：verified` **不再算数**——此前执行者自己
  写一行同样的话就能骗过闸。收紧前后都有测试钉住（见下方变异记录）。

**3. 记账与审计**：验证者同时落 `subagent/start` + `verify/verdict`（失败路径落
`subagent/start` + `subagent/report`，**不落 verdict**——没结论就是没有结论），`verifierId` 两处一致。

**3) 去重 / 复用：主体指纹是唯一依据**
- 键 = `主张 + 主体内容指纹`。**在跑去重**：同键并发（同一批里两个相同调用）只真跑一次验证者，
  两个调用共享同一份结果。
- **复用**：同键且已完成 → 不重跑，直接回既有结论并在文本里写明「未重跑」。**只缓存 `verified`**——
  `falsified` 会被「改完再来」改变、`inconclusive` 往往意味着环境缺东西（缓存它会让环境修好后仍拿旧结论）。
- **指纹 = 主体内容**：主体 = 显式 `artifacts` ∪ **会话中最后改动的非文档文件**（判据函数与完成门**同源**，
  由 `lastMutatedFiles` 单一来源导出；但**窗口不同**：验证主体用会话全量、完成门只看本轮 `seq > runStartSeq`。
  主体偏大是**有意保守**——宁可多验不漏验），逐个文件取 `fileHash`（`content-hash.ts`，与代码图索引同一实现）。
  拿不到指纹（文件不存在/不可读）→ **只去重、不复用**（没有「主体未变」的依据就不复用）。
- **复用也落事件**（`reused: true`）：否则「改动写回了同样的内容」时，完成门只看到早于该改动的旧结论
  → 判定不通过 → 模型再问 → 又复用 → **活锁**。落一条新事件即解（语义也诚实：这次没重跑）。

**4) 进度转发**：子代理与验证者的嵌套运行此前**不转发** `onToolCall`/`onToolResult`（peer 转发，
它们没有）——于是验证者跑 16–37 分钟期间父级/CLI 一片空白。现已对齐 peer（两处都转发）。

#### 实现中撞到的坑 → **已修**（2026-09-15 同日）

**坑**：`request-step` 在「带工具调用的一轮」只记 tool-call 块，**同一轮的 assistant 文本被丢弃**。
对验证者是直接伤害：它若把 `VERDICT:` 写在还要继续调工具的那一轮，这句话**到不了 verify_work**
（完成门判 inconclusive，而模型以为自己已给结论）；对重放也是损失（看不到模型当时的判断）。

**修法**（用户裁定「没有需要兼容的才对」——不留双路）：那一轮的 `content` 记为
`[text 块（若有）, ...tool-call 块]`。**事件契约没变**（`content` 一直是 `ContentPart[]`），
下游也早就准备好了（`to-llm.ts` 一直是 `content: text || null` + `tool_calls`）。

**「provider 兼容未知」已核实**（这是当时唯一的顾虑）：真冒烟打 hub（`npm run test:smoke`
的 `llm.smoke.test.ts` 新用例）——「content 非空 + tool_calls」的 assistant 轮**被接受**（HTTP 200，1.0s）。
此前这种形状从未发给过 provider（文本一直没记 → content 恒 `null`），所以必须实测而非推断。

**测试**：`assistant-text-with-toolcalls.test.ts` 三例——同轮文本+工具都落盘（顺序文本在前）、
无文本时不塞空 text 块（形状不变）、以及**原先到不了的那条路径**现在是 E2E 可覆盖的
（验证者中间轮写 VERDICT → 截断 → 工具如实标注「它被截断前写的是 verified」）。
变异记录：把那一轮退回「只记 tool-call」→ 2 例转红 `exit=1`，还原 `exit=0`。

#### 变异记录（规则必红，含退出码）

| 变异（塞违规/去掉机制） | 结果 |
|---|---|
| 完成门改回**子串匹配**（去掉读事件） | `completion-guard.test.ts` 的「收紧」用例转红，`exit=1`；还原后 `exit=0` |
| 去掉**截断降级**（`truncated ? 'inconclusive' : parsed.verdict` → `parsed.verdict`） | `verify-tool.test.ts` 的截断用例转红，`exit=1`；还原后 `exit=0` |
| runner 忽略 `input.verifyBudget`（退回子代理缺省） | `verify-budget-e2e.test.ts` 转红，`exit=1`；还原后 `exit=0` |
| 关掉**去重/复用**（`key` 恒为 undefined） | 3 例转红（工具 2 + E2E 1），`exit=1`；还原后 `exit=0` |
| 去掉**验证者进度转发** | E2E 转发用例转红，`exit=1`；还原后 `exit=0` |
| 退回「带工具调用的一轮只记 tool-call」（丢文本） | `assistant-text-with-toolcalls.test.ts` 2 例转红，`exit=1`；还原后 `exit=0` |

#### Testing 判据

- 单测：schema 三值/必填 fail loud；fold no-op 且 `current === foldSession(events)` 不变式成立；
  闸读字段（verified/falsified/inconclusive/早于改动/仅文本 → 五条）；工具落痕（成功路径 start+verdict、
  失败路径 start+report、未注入 annotate 可跑）；截断降级；成本行；`verifyBudgetFromEnv` 缺省/覆盖/非法。
- E2E（真 AgentRunner + mock LLM）：预算 1 轮 → 结论 `inconclusive` + `stopReason=budget-turns` +
  文本写明未跑完 + 完成门不放行；对照（预算充足）→ `verified` + 成本行；**同一主张 + 主体未变**
  第二次调用 → 只起 1 个验证者会话 + `reused: true` 事件 + 文本写明未重跑；验证者的工具调用
  出现在父级的进度流里。
#### 真跑判据（**2026-09-15 已取到**，真 provider / 真 CLI / 最小工作区）

两次独立真跑（工作区 `/tmp/vrun1`：`hello.ts` + `check.mjs`；任务书 `.scratch/daluo-self-review/accept-*.md`；
`node packages/cli/dist/run.js run … --trust`，模型 deepseek-flash，窗口声明 200k）：

**A · 同主体同主张 → 只跑一次**（判据：不得触发两次真验证）

```
verify_work 调用 2 次，claim 逐字相同：「hello.ts 的改动已保存且 node check.mjs 通过」
subagent/start（verify-*）事件：**1** 个       ← 只起了一个验证者会话
verify/verdict 事件 2 条：
  ① {verdict: verified, reused: false, turns: 11, usage: {prompt 93998, completion 4864, cached 79232}, subjectHash: 38b0df913f209eae,
     artifacts: [hello.ts, check.mjs]}
  ② {verdict: verified, reused: true,  同一 subjectHash}
第二次工具结果含「未重跑」：true
```

**样本②（重跑同一任务书，日志留档）**：`verify_work` 2 次（claim 逐字相同）、`subagent/start` **1** 个、
verdict ① `{verified, reused:false, turns:9, subjectHash:38b0df913f209eae}` ② `{verified, reused:true, 同一 hash}` —
**与样本① 逐项一致**（subjectHash 由文件内容决定，两次相同是应该的；turns 9 vs 11 是模型自然波动）。

**顺带取到一条真实的预算标定**：一次正常验证 **9–11 轮 / prompt 94k / completion 4.9k**——
远低于缺省 60 轮，说明缺省档不会误伤正常验证（当初定 60 而不是 30，就是怕把好验证也截掉）。

> **证据留档**：两次运行的会话日志已入仓库 `.scratch/daluo-self-review/accept-logs/{A-dedup,B-truncation}.jsonl`，
> harness 为 `.scratch/daluo-self-review/accept-run.sh`（真 CLI + 真 provider，凭据从本机文件读、不入仓库）。
> 记账教训：**第一次跑完 A/B 时我为了干净环境 `rm` 了会话日志**，把原始证据删了（数字是当场摘取的、已入档，
> 但原件没了）——于是重跑两次并留档。**先归档再清理**，这条本轮犯了两次。

**B · 被截断 → 不算通过**（判据：截断必须如实说明且不被完成门当作通过）

用旋钮把它压到极限：`DALUO_VERIFY_MAX_TURNS=1`（装配方一侧放宽/收紧的那条路也一并真跑验了）。

```
verify/verdict：{verdict: inconclusive, turns: 1, stopReason: budget-turns,
                 usage: {prompt 5898, completion 171, cached 5376}}   ← 样本② 同 prompt 5898 / completion 98
工具结果首行：独立验证结果：inconclusive（无法判定）
证据：验证者未跑完：budget-turns（上限 1 轮（DALUO_VERIFY_MAX_TURNS 可放宽））——没跑完的验证不当作通过；
   （验证者未给出可解析的 VERDICT 行）
goal/set：active → **blocked**（模型最终置 blocked，且明确写「未获独立验证通过」）
完成确认：**没有**（全程无「已确认完成」）
```

即：**截断 → 如实降级 → 完成门不放行**，且模型没有硬凑 VERDICT、也没有去改产物刷绿。
被截断的验证者只烧了 1 轮 / 5.9k prompt（对照 A 的完整验证 11 轮 / 94k）——上限确实按设计兜住了成本。

#### 一条**撤回**的观察（2026-09-15 同日）

样本① 的真跑收尾打了「完成未被确认：改过文件但未检测到成功通过的可执行验证」，我据此在 spec/TODO 里断言
「这个最小项目里没有 npm test/vitest/tsc 入口、`node check.mjs` 不在 `DEFAULT_VERIFY_PATTERNS` 里
⇒ ① 永远无法满足」。**这条断言是错的**，用真实代码复核后撤回：

```
$ node /tmp/diag-gate.mjs .scratch/daluo-self-review/accept-logs/A-dedup.jsonl   # 样本② 的留档日志
isVerificationCommand("cd /private/tmp/vrun1 && node --version && node check.mjs") = true
inspectVerification: {mutated:true, blocked:false, verifiedBy:"cd ... && node check.mjs"}
independentVerificationPassed: true
conditions: {verificationMissing:false, independentMissing:false, ...}   ← 全部 false，样本② 根本没 nag
```

`check` **本来就在**模式表第三条（`(build|compile|make|check|verif\w*)`），`node check.mjs` 匹配；
样本② 同任务书、同代码，收尾**无** nag（已确认完成）。所以：

- **① 并非不可满足**，我原来的机制解释是编的（又一次「从单点观察推出机制并当成结论」）。
- 样本① 那次 nag 的**真因未知**且**日志已被我删掉**（见下方记账教训）⇒ 无法诊断。
- 故**不据此改动判据**。已按此待办做了测量（同日，见下）。

## 演进7：目标模式改判为**用户显式开启**、取消代建（2026-09-16，用户实测）


**触发**（用户原话）：「为什么我直接输入会话，他走的就是 goal 模式，这个不应该是手动开启或者通过 `/命令` 开启的吗」
——接着：「关于 goal，我建议你参考其他项目，我觉得目前实现是不对的，应该是用户指定开启」。

**实测复现**：普通会话里随便说一句，日志里就会出现 `goal/set {goalId: 'g-auto-…', status: 'active'}`
（harness 从本轮 prompt 猜出来的目标），紧接着是 `[system 纠正] …显式声明完成`。用户没要求过任何目标语义。

### 三处上游实读（**逐字取源复核**，不是凭印象）

| 项目 | 目标是怎么来的 | 什么时候管你 | 关掉的办法 |
|---|---|---|---|
| codex | `create_goal` 的工具描述原文：*"Create a goal **only when explicitly requested** by the user or system/developer instructions; **do not infer goals from ordinary tasks**."*（`codex-rs/ext/goal/src/spec.rs:40-46`）——**不代建、不推断** | 续跑只发生在 `goal.status == Active`（`ext/goal/src/runtime.rs:388,439`）；`Feature::Goals` 本身 `Stage::Stable / default_enabled: true`（`features/src/lib.rs:1588-1593`），**惰性**：没有 goal 就什么都不做 | `codex --disable goals` / `features.goals=false`（`cli/src/main.rs:1044-1045`，全局可重复） |
| dsh | 目标只由 `/goal` 命令或模型调工具建立（`packages/goal/command-goal/src/index.ts:20,44`）；进程内 `activation` 缺省是 **`disarmed`**（`packages/goal/goal/src/index.ts:256-266`），只有显式建立/恢复才会 armed | goal `armed` 时以 idle 回合续跑，到 `maxGoalRounds` 以 `round-limit` 收束（`goal-round-driver/src/index.ts:166-169`） | 不建目标即可；没有专门的「设置开关」，靠 preset 组合取舍 |
| claudecode | **没有 goal 对象**（只有 TodoWrite / Task v2）；完成门禁是 Stop 钩子（可拦截，但要用户自己配） | —— | —— |

**结论**：三家**没有一家**从 prompt 推断目标。dsh/codex 的目标都是**显式建立**的（命令/工具/明确要求），
codex 甚至把「不要从普通任务推断目标」写进了工具描述。我们的 `g-auto-*` 代建在参考里找不到依据，
而且它的方向是反的：为了让契约「绕不过去」，把**要不要进入目标语义**这件事从用户手里拿走了。

### 修法（四件，都在同一次提交）

1. **目标模式缺省关**，只由用户显式开启：网页设置 `ui.goalMode=on`（`spec/settings.md` 决策 5 的新行）、
   CLI/MCP `DALUO_GOAL=1`（`goalModeFromEnv`，`1/true/on/yes` 大小写不敏感）、嵌入方 `RunInput.requireGoalCompletion: true`。
2. **删掉代建那条判据**（`declarationMissing` + `g-auto-*` 建目标 + 相关的提醒措辞）。动过手不再默认要求表态。
3. **两条保证解耦**：`verifyGate = requireVerifiedCompletion !== false`（缺省开，与目标模式无关）、
   `goalMode = requireGoalCompletion === true`（缺省关）。此前串在一条开关上——若照旧，翻面会把**验证核验**一起关掉。
4. **`goal` 工具随模式下线**：不开模式就不注册它，`capability: 'goal'` 的行为指引（`GOAL_PROMPT`：
   「开工前若目标明确，先 goal create 设定目标」）也随之不注入——这条指引正是「普通会话被套上目标」的另一半原因。

### 影响面（含两处**被动的收紧**，如实记）

| 变化 | 方向 | 说明 |
|---|---|---|
| 普通会话不再出现 `goal/set` / 不再被催表态 | 松（用户可见的修复） | 判据：只跑命令就收尾 → 2 次调用 / 0 条纠正 / 0 条 goal 事件 |
| 目标模式开、**模型没建目标** → 不代建也不催 | 松 | 判据：`requireGoalCompletion: true` + 无 `goal create` → 仍 2 次调用 |
| 嵌套运行（子代理/peer 成员/验证者）**真的**继承验证核验 | **紧**（修的是文档与实现的背离） | 修前 `requireGoalCompletion: false` 把验证核验一起关掉；现由 `permission-ask.test.ts` 等用例暴露出差异并显式改判 |
| repeat-guard 的 class 档放宽只在**真有活跃目标**时生效 | **紧**（对普通会话） | 放宽的前提是活跃目标，而目标不再代建 ⇒ 普通会话按原阈值（16 次类重复）收束 |
| textLoop / budget 的「文本出口往返」来源 | 换 | 制造往返的闸从「动过手必须声明」变成「验证核验」；判据里的假工具相应取 `edit` 形状（改动类工具名 + `path`），否则一轮即停、预算闸压根不会被经过（**判据会静默失去区分力**） |

### 判据与变异（4/4 转红）

| 变异 | 转红 |
|---|---|
| M1 `goalMode` 默认翻回开（`!== false`） | `goal-mode.test.ts`（缺省工具面里不该有 `goal`） |
| M2 恢复代建（`actionsPerformed && 无活跃目标 → append goal/set`） | `goal-completion.test.ts`（缺省零目标事件那条） |
| M3 目标判据无视 `goalMode`（有活跃目标就催） | `completion-guard.test.ts` 4 条 |
| M4 两块标志重新耦合（`verifyGate = goalMode && …`） | `goal-completion` / `text-loop-recovery` / `budget` 共 9 条 |

记账：变异脚本自己先栽过一次——还原时没把内存里的工作副本一并重置，M1 的变异残留叠到 M4 上，跑出
「M4 仍绿」的假结论。补上 `FILES = dict(BACKUP)` 并重跑才拿到 4/4。**「仍绿」先怀疑夹具，再怀疑判据。**

### 真跑判据（2026-09-16 已取到：真 provider / 真 CLI，同一任务书跑两次）

证据入仓库：`.scratch/goal-optin/{task.md,accept.md,logs/A-goal-off.jsonl,logs/B-goal-on.jsonl}`；
判据不是 grep，而是**用真实代码回放日志**（`EventLog.restore` + `log.state.goal`）。

| 项 | A 缺省 | B `DALUO_GOAL=1` |
|---|---|---|
| `goal/set` | **0** | **2**（模型自建 `g-mu4ul5yr`：`active` → `blocked`） |
| `g-auto-*` 代建 | 0 | 0 |
| `state.goal` | `null` | objective/criteria 都在 |
| `[system 纠正]` | 1 条，且是**独立验证**那条（一个字没提目标） | 0 条 |
| 模型对「有没有 goal 工具」的回答 | 「我的工具列表里没有 `goal` 工具」 | 「有」，并真的 create + update |

也就是说：**关着=工具不在、零目标事件、提醒只剩验证；开着=能建目标、且不再出现代建。**
两处环境侧差异（任务书曾在沙箱允许目录之外；Guardian 对「执行工作区内 .mjs」两次判定不一致）已在
`accept.md` 里如实记下，都不作为本改动的证据。

### 诚实边界

- **关掉模式后普通会话里没有 `goal` 工具**：用户若在普通会话里说「把这个记成目标」，模型做不到——要么先开模式
  （网页设置/`DALUO_GOAL=1`），要么改用 todo。这是「工具随模式下线」的直接代价；换来的是**普通会话的工具面与系统指引里
  一个字都不提目标**（比「工具在但提示词叫它别用」更难被误用）。
- **历史会话里已有的活跃目标**：翻面后不会消失，但**只有开着目标模式的那一轮**才会被要求表态。
- **`/goal` 命令仍不做**：本轮只做「用户显式开启」这一种入口（网页开关 + env + RunInput）。
  斜杠命令（dsh 的 `/goal`）在我们的入口清单里还没有位置——这是**排低**，不是不做（`spec/roadmap.md:18` 的三态口径）。

## 演进 A2b-7：**假绿检测**——`exit 0` 不等于验过（2026-09-22，G5-48 / P0-04）


**触发**：路线图工作流④ 首条推荐，「判据最硬的一条」——「exit 0 但 0 个测试跑过」要被识别为假绿。

**缺陷对象**（本笔亲读 + 真跑）：完成门的「改过代码必须有通过验证」只认三件事——
不是 `{error}`、没有否定退出码（G2-20 收的）、命令命中验证模式。**但退出码 0 不等于验证过**：
`npx vitest run --passWithNoTests` 在一条测试都没匹配到时**照样退 0**，输出明说
「No test files found, exiting with code 0」（本机真跑复现）；`pytest` 空目录收集到 0 个用例时**原本退 5**，
一旦被 `|| true` / 管道末段掩盖也变成 0。⇒ 完成门把「什么都没验」记成「验过了」。

**上游同口径**（tianshu `agent/worker-write-gate.ts:15-38`，二手引用
`.scratch/agent-gap-research/E-tianshu-source-map.md` §3#11）：`exit 0 + 0 passed` 判为
`declaredFalseGreen`、**永不 `passed`**；同族的条件矩阵还有两条本仓**已具备**（见下「已有的那两条」）。

**做法**：
1. **新模块 `agent/false-green.ts`**：`FALSE_GREEN_DECLARATIONS` —— **可审计的模式表**，
   每条带 `name` / `test` / `sample` / `reason` / `source`；`detectFalseGreen(output)` 返回
   `{declaration, sample}`，`sample` 是**真实输出里那一行**（不是表里的样本）。
2. **事件级判定事实**（`tool/result.falseGreen`，不过结果预算）：同 `exitSemantics` 的理由——
   `output` 会被预算换成 stub，「No test files found」挂在正文上会被冲掉。bash 在**源头**算（全文还在手上）。
3. **完成门**：`isGenuinePass` 增加一条 `falseGreen === undefined`；假绿**既不算通过也不算失败**
   （同否定退出码），另把条数如实记进 `inspectVerification().falseGreenRuns`，
   由提醒文案**点名**（不说清模型只会把同一条命令再跑一遍）。

**判据取源纪律（本仓「断言先取源」）**：表里每条模式都必须有**真跑取到的原文**，取不到就标 `upstream`。
本机真跑取到的四家（构建这些原文用的命令与退出码）：
- vitest：`npx vitest run --passWithNoTests --dir <空目录>` → `No test files found, exiting with code 0`，**exit 0**
- node --test：空目录 `node --test` → `tests 0` / `pass 0`，**exit 0**
- pytest：空目录 `pytest` → `collected 0 items` / `no tests ran in 0.02s`，**exit 5**
- cargo：`cargo new --lib <空库> && cargo test` → `running 0 tests` / `test result: ok. 0 passed; …`，**exit 0**

**未核实（如实记）**：`jest` / `mocha` / `go test` 的具体零用例声明句**本机无该框架**，未取源 ⇒
**不写进表**（凭印象写模式正是本仓禁止的）。要加它们的条目，先按上表方式真跑取样本再入表。

**已有的那两条（本仓已具备，不重复做）**：
- 「**只读 worker 跳过码门**」：`inspectVerification` 只在**改过非文档文件**（`mutated`）后才要求验证，
  纯读轮次不要求——既有判据 `completion-guard.test.ts:146,188,195,393`。
- 「**环境问题不记模型能力惩罚**」：与 G2-20 同族——环境性失败走 `{error}`；
  假绿/否定退出码都**只记事实、不折算成模型能力**（完成门只如实记数与点名，不改判据）。

**判据（+10）**：
- `core/test/agent/false-green.test.ts` 7 条：表自证（用自己记的 sample 必须命中自己的模式）/
  表可审计且出处只两档 / 四家真框架原文都命中 / **不误伤**（空输出=tsc 静默成功、`N passed`、build 日志
  一律不是假绿——「没有计数行」≠「零用例」）/ 证据指向真实输出那一行 /
  **真跑** vitest 无测试文件 → 带证据 + 完成门拒 + 文案点名 / **真跑一条真通过的验证**（`node --test`）
  → 不带证据 + 完成门认。
- `tool-result-budget.test.ts` +2（真走 AgentRunner/dispatch）：假绿证据**不过结果预算**（正文被换 stub 仍在）、
  拦成 error 时**一并丢掉**。
- `session/event/schema.test.ts` +1：`falseGreen` 脏形状拒、旧事件零迁移。

**变异（5 条，退出码均 1；还原后四个源文件 `shasum -a 256` 与原始逐一一致）**：
- **M1** `isGenuinePass` 去掉 `falseGreen === undefined` ⇒ 1 红（假绿被记成 `verifiedBy`）；
- **M2** bash 成功支不再附 `falseGreen` ⇒ 1 红；
- **M3** 表里删 `vitest-no-test-files` ⇒ 2 红（真跑那条 + 表自证那条）；
- **M4** dispatch 不把它落进事件 ⇒ 1 红（**如实记**：第一版判据是**手写事件**、绕过了 dispatch，
  M4 **0 红**——正是自审教训①「判据看着有、其实没打到改动上」；补了走真 AgentRunner 的两条判据后才红）；
- **M5** `inspectVerification` 不再记 `falseGreenRuns` ⇒ 1 红（点名/记数那半也有人看管）。

**诚实边界**：
- 表**只覆盖本机真跑取到源的四种运行器**（+ 上游 `0 passed`）；jest/mocha/go 未核实（见上）。
- 只在**零用例声明**上生效；`set -o pipefail` 那类「末段成功 ≠ 整条管道成功」的老盲区**仍未治**
  （写在 `completion-guard.ts` 头部，属另一笔）。
- 只按**声明句**判，不解析测试框架语义（不数「跑了几个用例」）——所以它是**必要条件**不是充分条件：
  过了这道闸仍可能验得不充分，独立验证（A2b-5）是另一层。

---

## 演进：交付门两条（`G5-49`/`G5-56`，2026-10-14 第 115 批）


| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-56` 交付门禁（`/goal` 模式围绕目标自动续跑直到门禁通过） | **已在**：目标模式由**用户显式开启**（设置面板 / `DALUO_GOAL=1`），随后 `completion-guard` 把 request 的**文本出口**改成先过闸：有活跃目标且未确认 ⇒ 不结束，**回归 request 继续跑**（并带一条**有界**提醒，防纠正循环本身变成死循环）—— 这就是「围绕目标自动续跑直到门禁通过」。判据：`completion-guard.test.ts` 68 例 + `goal-completion.test.ts` 18 例（含「不创建目标也绕不过」的 A2b-3 专项） |
| `G5-49` 中途达标短路 + 义务守卫（与批末聚合同参判定，且给对抗性验证者留出证据） | **已在（形态不同）**：①**中途达标短路**：完成门是**每轮**评估的（不是批末聚合一次）—— 目标被确认当轮就能收；②**义务守卫**：四条判据并列（活跃目标确认 / **改过文件必须有验证** / 声明来自 harness 观察到的动作而非模型自述 / **独立验证**），任一条不满足就不放行；③**给对抗性验证者留证据**：`verify_work` 的独立验证 + **复现门**（主控亲手再跑 worker 自报通过的那条命令），「测试绿不算数」这半比上游更严。**触发条件**：真出现「批末聚合与逐轮判定给出不同结论」的实例 ⇒ 那时再谈两处共用同参 |
