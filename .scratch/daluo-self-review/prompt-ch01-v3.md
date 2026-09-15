# 任务：源码解读站 · 第 1 章「真相层：事件日志与 fold」（v3：用**代码结构图**重做）

你正在给「大罗（daluo）」写**源码解读站的第 1 章**。本页**唯一允许写入**的文件：

**产出：`docs/chapters/01-event-log-fold.html`**

**不要修改** `docs/index.html`（总览，已存在，只读，要**复用**它的风格与导航写法）、`docs/assets/style.css`
（**复用其 class，不要新建样式表**）、任何 `packages/**`、`spec/**`。本副本**没有 node_modules**：
不要跑代码/测试/构建——这是「读源码 + 写文档」的任务。

## 动笔前（顺序照做）

1. **先读标准**：`.scratch/daluo-self-review/prompt-v2-standards.md`——深度四件套（不变量 / 判定条件贴逐字代码 /
   失败模式 / 为什么不是另一种写法）、设计 token 与组件、几何硬要求。**本页按它达标。**
2. **用代码结构图取结构（不要靠 grep 拼）**：仓根已备好派生索引 `.daluo/index/code-graph.json`。
   用 `repo_graph` 工具（或直接读该 JSON）先拿到：
   - `stats`：看清各包规模，确认「真相层」这几个模块的位置；
   - `module packages/core/src/session/fold.ts`（以及 event-log.ts / storage/jsonl.ts / event/schema.ts /
     session/compaction.ts / search/derived-index.ts）：**导出符号 + `文件:行号` + 内部依赖**；
   - `who-imports <path>`：谁在用它（影响面，写「改动波及面」时用）；
   - `flow <symbol>`：从某个符号沿 import 边双向追踪（写「一条链路」时用）。
   **这些 `文件:行号` 是编译器算出来的，直接可引用**；但**摘录的代码正文仍必须你自己逐字读**（不许凭符号名想象）。
3. 精读这几份 spec（「为什么这么设计」的第一手材料）：`spec/event-log.md`、`spec/fold.md`、
   `spec/jsonl-store.md`、`spec/derived-index.md`、`spec/compaction.md`。
4. 只读**本章模块**的源码（不要通读全仓）：`packages/core/src/session/{event-log,fold,compaction}.ts`、
   `session/storage/jsonl.ts`、`session/event/schema.ts`、`search/derived-index.ts`。

## 本章要讲清（每个机制按标准的**四件套**写）

- 事件契约：有哪些事件类型；`seq` 为什么必须单调；`append` 为什么**拒绝孤儿 `tool/result`**。
- append-only JSONL 是**唯一真相**，`fold` 只是**读法**（禁止 result-sourced / 禁止第二份真相快照）——
  给一句**可证伪的不变量**。
- `fold` 投影成 `FoldedSession`：哪些事件合并进 messages、哪些只改状态；为什么必须能重放出同样上下文。
- 派生索引（SQLite/FTS5）为什么**可丢弃**、越界为什么抛 `DerivedIndexBoundaryError`。
- 压缩产物**也落事件**（不是内存态改写），以及它在上下文预算里的位置。

## 硬性要求

- **≥3 张手写内联 SVG 机制图**（真图形，非 ASCII），每张配 `figcaption`，图内标注**真实文件名/符号**。建议：
  追加路径（调用方 → `EventLog.append` → seq 校验 → 拒孤儿 → 落 JSONL）/ fold 投影（事件流 → `foldSession` → 上下文）/
  真相与派生（JSONL 唯一真相 → SQLite FTS 可丢弃派生 → 压缩产物本身也是事件）。
- SVG 必须良构：标签闭合、属性带引号、`&` 转义；**文字不得相互重叠、不得越出 viewBox**；
  居中注记的估算宽度必须小于左右空档（放不下就换行或下移成脚注行）。
- **≥6 段 `<pre>` 逐字代码摘录**（每段 ≤12 行），每段紧邻给 `文件:行号` 出处；行号**必须真读过**。
- **≥6 条「坑/反直觉」**，每条给证据锚点（`文件:行号` 或 spec/TODO 段落）。
- 诚实：引用必须真实；拿不准写「未核实」，**不许编造**。语言中文；标识符保持原文。
- **零 JS、零外部依赖**（不引 CDN/外部字体）。页面骨架：`<html lang="zh-CN">`；
  顶部导航条与总览页一致并带「← 总览」回 `../index.html`（**其它章节条目保留「编写中」写法**，与总览页一致）；
  `<h1>` 标明「第一章 · 真相层：事件日志与 fold」；**页脚**：`本次解读基于 commit 82cdc53`、
  `由 daluo 自审产出`、生成日期、许可 MIT。

## 收工前自检（不通过不算完成）

1. 仓根跑 `node scripts/check-docs-site.ts`——**必须 exit 0**（它验结构 / SVG 良构 / 本地链接存在 /
   图内文字重叠与越界 / `X.ts:NN` 引用真实性）。报红就改到过，**不要**用 `--allow-missing` 之类后门，
   也不要因为过不去就删内容。
2. 数一遍：`<svg>` ≥3、每张 `figure` 有 `figcaption`、`<pre>` ≥6（每段 ≤12 行且带真实出处）、
   「坑」≥6、零 `<script>`。
3. 抽查 5 条 `文件:行号` 回源码核对（行号错 = 不合格）。
