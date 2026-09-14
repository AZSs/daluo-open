# 任务：源码解读站 · 第 2–5 章（**每次会话只做一章**）

> **v2 起：动笔前先读 `.scratch/daluo-self-review/prompt-v2-standards.md`**（深度 + 设计 + 验收）。
> v1 总览被判「太丑，读的不够深」，本文件里「≥3 张图」「复用 style.css」等要求**以 v2 标准为准**；
> 每个机制必须写全**四件套**（不变量 / 判定条件+代码摘录 / 失败模式 / 为什么不是另一种写法），
> 并额外给**反直觉与易踩坑清单**（≥4 条，去 `TODO.md`、`spec` 演进段、带 `★` 的测试里挖）。
> 版式按 v2 标准重做（token 色板、四阶标题、`.callout`、`.decision` 卡片、`pre` 带出处、sticky 页内目录）。

你正在给「大罗（daluo）」这个仓库写**源码解读站**的章节页。总览页与样式已存在：
`docs/index.html`（结构与导航条要与它一致）、`docs/assets/style.css`（**复用**它的 class）。

**本次只做下面「本次要做的章」那一章**，产出**一个** HTML 文件；**不要**写其它章，也不要改动
`docs/index.html`、`docs/assets/style.css`、任何 `packages/**` 与 `spec/**`（它们只读）。
本副本**没有 `node_modules`**：不要运行代码、测试或构建——这是「读源码 + 写文档」。

## 通用要求（每章都适用）

1. **先读**：`docs/index.html`（看导航条写法、章节标题、风格）、`docs/assets/style.css`（复用 class，
   如 `.site-nav`、`figure`/`figcaption`、表格、`.svg-title`/`.svg-sub`/`.svg-note`/`.svg-mono`；
   **不要新建样式表**，页面级微调可内联一个小的 `<style>`），以及该章列出的 `spec/*.md` 与源码文件。
2. **≥3 张手写内联 SVG 图**（真图形，不是 ASCII），每张配一句「这张图在说什么」（`figcaption`），
   图内标注**真实文件名/符号**。图要画出**结构或时序**，不要画成一段文字。
3. **SVG 必须良构且布局不得出错**（这是硬要求，上一章曾栽在这上面）：
   - 标签闭合、属性带引号；文字里不得出现未转义的 `<` / `&`（用 `&lt;` / `&amp;`）。
   - **文字不得相互重叠、不得越出 `viewBox`**。画完自己量一遍：一条**居中**标注的估算宽度
     （中文字数 × 字号 ≈ 宽度，ASCII 约 0.55 × 字号）**必须小于**它左右两侧盒子之间的空档；
     放不下就**换行**，或**下移成图底脚注行**（脚注行仍要在 `viewBox` 内、且不压到盒子）。
   - 盒子之间留出箭头通道；箭头端点落在盒子边缘，不要穿过文字。
4. **诚实**：所有 `文件:行号` 与 `spec/*.md` 引用**必须真实**（你真去读过）；拿不准写「未核实」，**不许编造**。
5. 语言中文；标识符保持原文（如 `Scheduler`、`tool/result`、`completion-guard`）。
6. **零外部依赖、零 JS**：不引 CDN、不引外部字体。
7. 页面骨架：`<html lang="zh-CN">`；顶部导航条**与总览页一致**并带「← 总览」回 `../index.html`；
   `<h1>` 用该章标题；正文分节；**页脚**写 `本次解读基于 commit 79fce7e`、`由 daluo 自审产出`、生成日期。
8. 章末给**上一章 / 下一章**链接（见每章「导航」）。
9. **收工前自检**：只写了本文件；`<svg` ≥3、`figure`/`figcaption` 配齐、有 `<html lang="zh-CN">`、无裸 `&`、以 `</html>` 收尾；
   抽 3 条 `文件:行号` 回源码核对；导航链接目标文件名正确。

---

## 本次要做的章：第 2 章 · 主循环：Scheduler 与 steps

**产出（唯一允许写入的文件）**：`docs/chapters/02-scheduler-steps.html`
**导航**：上一章 → `01-event-log-fold.html`；下一章 → `03-tools-decision-points.html`

**要讲清的问题**
- `Step` 接口与**游标**：主循环为什么不是 `for` 循环，而是「当前 step → `outcome.next` → 下一个 step」；
  `end` 之外还有哪些出口；`MAX_STEPS` 之类的护栏在哪。
- **8 个护栏 step 的分工**：先真的把 `packages/core/src/session/scheduler/steps/` 里的文件列出来，
  按实际文件名逐个说清「它拦什么、什么条件下把游标拨到哪」（例如预算、重复提醒、拒绝熔断、计划、
  文本循环、溢出、完成度……名称以你读到的为准）。
- **背板与业务闸的边界**：调度器只认 `Step` 接口、不认识业务语义；具体 step 由 `agent/` 在**装配期显式连线**。
- 为什么分支写成 step 而不是 `if`（声明式编排这条原则的落点）。

**材料**：`spec/scheduler.md`、`spec/engineering-skeleton.md`、`spec/agent-runner.md`、`spec/policy.md`；
源码 `packages/core/src/session/scheduler/scheduler.ts`、`session/scheduler/steps/*.ts`、
`agent/runner.ts`、`agent/tool-dispatch.ts`。

**图建议**：① 游标推进（一步的 `outcome.next` 如何决定下一位）；② 8 个护栏 step 各自拦什么（一张分工图）；
③ 装配期连线（`runner.ts` 把 step 串成链，而 `Scheduler` 不知道业务）。

---

## 本次要做的章：第 3 章 · 工具与决策点

**产出**：`docs/chapters/03-tools-decision-points.html`
**导航**：上一章 → `02-scheduler-steps.html`；下一章 → `04-governance.html`

**要讲清的问题**
- **工具契约与注册表**：一次工具调用的入参与回显约定；`ToolRegistry` 如何装配；
  公开面为什么要**策展/收窄**（`readOnly` 收窄、名称唯一性与「无兼容承诺」的边界）。
- **并发分发**：多个工具调用为什么可以并行、边界在哪。
- **五个 waterfall 派发点**：`request` / `preExecute` / `execute` / `postExecute` / `error` 各自何时触发、
  能改什么、为什么走 cordis waterfall（可插拔决策点这条原则的落点）。
- **策略档位与确认通道**：档位怎么决定 ask/allow/deny；`ask` 在**无交互通道**下为什么 fail-safe 拒绝；
  拒绝如何被计数并触发熔断。

**材料**：`spec/decision-points.md`、`spec/policy.md`、`spec/tool-registry.md`、`spec/parallel-tools.md`、
`spec/c1-permission-ask.md`、`spec/edit-tool.md`；源码 `packages/core/src/agent/tools/`（挑代表文件）、
`agent/tool-registry.ts`、`agent/tool-dispatch.ts`、`hooks/decision-points.ts`、`agent/policy.ts`。

**图建议**：① 一次工具调用的全链路（请求 → 五个决策点 → 执行 → 结果落事件）；② 注册表装配与收窄；
③ 策略档位与 `ask` 通道（含无交互时的 fail-safe 路径）。

---

## 本次要做的章：第 4 章 · 会话治理：预算、压缩、记忆、检索

**产出**：`docs/chapters/04-governance.html`
**导航**：上一章 → `03-tools-decision-points.html`；下一章 → `05-collaboration-ext.html`

**要讲清的问题**
- **预算**：轮次预算与「工具结果」预算分别管什么、超了会发生什么（是被截断、被压还是被拒）。
- **上下文预算与压缩**：什么时候触发压缩；压缩产物为什么**也落事件**（不许内存态改写真相）；
  压缩后模型看到的上下文从哪来。
- **跨会话记忆**：记忆同样是「事件日志 + fold」，`projects` / `global` 两个 scope 的区别与写入时机。
- **可丢弃派生索引**：SQLite/FTS 为什么只是派生、边界在哪（越界抛 `DerivedIndexBoundaryError`）、
  删掉它为什么不影响真相。
- 治理与「会话真相＝事件日志」这条原则的关系：所有治理动作都留下事件痕迹。

**材料**：`spec/budget.md`、`spec/compaction.md`、`spec/a4-memory.md`、`spec/derived-index.md`、
`spec/repeat-reminder.md`；源码 `packages/core/src/session/compaction.ts`、`agent/` 下的预算相关文件、
`memory/*.ts`、`search/derived-index.ts`。

**图建议**：① 两道预算闸与压缩的触发位置；② 记忆的两个 scope 与 fold 读法；
③ 真相 / 派生 的可删边界（哪些文件删了不丢事实）。

---

## 本次要做的章：第 5 章 · 协作与扩展：团队、议会、编排、MCP/LSP

**产出**：`docs/chapters/05-collaboration-ext.html`
**导航**：上一章 → `04-governance.html`；下一章 → `../index.html`（总览）

**要讲清的问题**
- **团队**：成员编制与任务板；并发写入怎么保证不打架（CAS / 版本戳）；「临时成员 vs 议会席位」两套配额；
  用完即散的成员如何退场。
- **议会**：多个成员如何给出**结构化裁决**（不是自由文本闲聊），裁决怎么落成事件、怎么被主循环消费。
- **声明式编排**：工作流 DAG 如何用 step / 任务表达；子代理与工作流的分工。
- **对外能力两端**：MCP **双向**（把工具暴露出去 + 把外部工具接进来）、只读收窄与白名单；
  LSP 接缝为什么与后置诊断共用一份 config、不重复 spawn。

**材料**：`spec/agent-team.md`、`spec/council.md`、`spec/async-subagent.md`、`spec/a3-subagent.md`、
`spec/mcp-client.md`、`spec/mcp-server.md`、`spec/c3-lsp.md`；源码 `packages/core/src/agent/team/`、
`agent/council/`（或对应目录）、工作流相关文件、`mcp/`、`lsp/`。

**图建议**：① 团队 / 议会 / 工作流 三者的层级与职责边界；② 任务板的一次 CAS 写入（谁读、谁写、冲突怎么办）；
③ MCP 双向与 LSP 接缝（外部能力两端）。
