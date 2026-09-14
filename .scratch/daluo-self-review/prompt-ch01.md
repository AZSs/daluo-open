# 任务：源码解读站 · 第 1 章「真相层：事件日志与 fold」

你正在给「大罗（daluo）」这个仓库写**源码解读站**的**第 1 章**。总览页已由上一次会话产出
（`docs/index.html` + `docs/assets/style.css`）。本次**只新增一个文件**：

**产出：`docs/chapters/01-event-log-fold.html`**（本次唯一允许写入的文件）

**不要修改** `docs/index.html`、`docs/assets/style.css`（只读，要**复用**它的样式）、任何 `packages/**`、`spec/**`。
本副本**没有 `node_modules`**：不要运行代码、测试或构建——这是「读源码 + 写文档」的任务。

## 动笔前先读
1. `docs/index.html`：看它的**结构、导航条、章节划分与风格**（你要与之一致）。
2. `docs/assets/style.css`：**复用其中的 class**（如 `.site-nav`、`figure`/`figcaption`、表格样式、
   `.svg-title`/`.svg-sub`/`.svg-note`/`.svg-mono` 等），**不要**新建样式表。确有页面级需求时可内联一个小的 `<style>`。
3. `spec/event-log.md`、`spec/fold.md`、`spec/jsonl-store.md`、`spec/derived-index.md`、`spec/compaction.md`：
   这是「为什么这么设计」的第一手材料，按需精读。
4. 源码（**行号必须真去读**）：`packages/core/src/session/event-log.ts`、`session/storage/jsonl.ts`、
   `session/fold.ts`、`session/event/schema.ts`、`session/compaction.ts`、`search/derived-index.ts`。

## 本章要讲清的问题
- 事件契约：有哪些事件类型；`seq` 为什么必须单调；`append` 为什么会**拒绝孤儿 `tool/result`**（没有对应 tool-call 的结果）。
- 为什么 append-only JSONL 是**唯一真相**，而 `fold` 只是**读法**（禁止 result-sourced、禁止第二份快照）。
- `fold` 把事件投影成什么（`FoldedSession`）：哪些事件合并进 messages、哪些只改状态；为什么必须能重放出同样的上下文。
- 派生索引（SQLite/FTS5）为什么**可丢弃**、越界即抛 `DerivedIndexBoundaryError`。
- 压缩（compaction）在上下文预算里的位置：压缩产物**也落事件**，不是内存态改写。

## 硬性要求
- **≥3 张手写内联 SVG 图**（真图形，不是 ASCII），每张配一句「这张图在说什么」（`figcaption`），图内标注**真实文件名/符号**。建议：
  a. **追加路径**：调用方 → `EventLog.append` → seq 校验 → 拒绝孤儿 `tool/result` → 落 JSONL；
  b. **fold 投影**：事件流 → `foldSession` → 上下文（哪些事件合并进 messages、哪些只改状态）；
  c. **真相与派生**：JSONL（唯一真相）→ SQLite FTS（可丢弃派生）/ compaction 产物（本身也是事件）——画出「谁是真相、谁可以删」。
- **SVG 必须良构**且**布局不得出错**：标签闭合、属性带引号；文字**不得相互重叠**、不得越出 `viewBox`。
  画完自己量一遍：一条居中标注的**估算宽度**（中文字数 × 字号 ≈ 宽度）**必须小于**它左右两个盒子之间的空档；
  放不下就换行，或下移成图底脚注行。文字里不要出现未转义的 `<` / `&`（用 `&lt;` / `&amp;`）。
- **诚实**：所有 `文件:行号` 与 `spec/*.md` 引用必须真实（你真读过）；拿不准写「未核实」，**不许编造**。
- 语言中文；标识符保持原文（`tool/result`、`fold`、`seq`、`FoldedSession`、`DerivedIndexBoundaryError`）。
- **零外部依赖、零 JS**：不引 CDN，不引外部字体。
- 页面骨架：`<html lang="zh-CN">`；顶部导航条与总览页一致并带「← 总览」回 `../index.html`；
  `<h1>` 标明「第一章 · 真相层：事件日志与 fold」；正文分节；**页脚**写 `本次解读基于 commit 79fce7e`、
  `由 daluo 自审产出`、生成日期。
- 章末给**上一章 / 下一章**链接：上一章 → `../index.html`（总览），下一章 → `02-scheduler-steps.html`。

## 收工前自检（逐条过一遍再结束）
- 只写了 `docs/chapters/01-event-log-fold.html`，没改别的文件。
- 自查产物：`<svg` 数量 ≥3、`figure`/`figcaption` 配齐、有 `<html lang="zh-CN">`、没有裸 `&`、以 `</html>` 收尾。
- 抽查 3 条 `文件:行号`，回源码确认行号对得上。
- 导航链接的文件名与总览页 nav 里的写法一致（`chapters/01-…` ↔ 本页 `02-…`）。
