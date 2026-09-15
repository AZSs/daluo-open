# 任务：站点 5 件产物——第 2–5 章**并行 fan-out** + 总览改成**地图**

**现状**：第 1 章已产出（`docs/chapters/01-event-log-fold.html`，**不要动它**）。本次做剩下 **4 章**，
并把总览 `docs/index.html` 从「逐章介绍」改成**仓库地图**。

一套文档 = 5 个章节页 + 1 个总览页。**4 章互不依赖**（各是一个独立页面），**总览依赖各章**（它是地图）。
所以正确形态是**并行 fan-out + 依赖 join**——用本仓的 `workflow` 工具声明 DAG，而不是一章一章串着做。

## 第一步（必须先做）：建代码结构图

这是个大仓库、任务又是**跨模块结构解读**——所以**先建图再动手**：

```
node scripts/code-graph.ts
```

（索引落在 `.daluo/index/code-graph.json`，**增量、可丢弃、不进仓库**；本副本里**尚未建过**。）

- **只建这一次**，就在 fan-out 之前、由你（父级）建。4 个章节节点**只查不建**。
- 已建好后用 `repo_graph stats` 看**按包分布**，据此给每章划材料范围——**不要**一上来就逐文件读、
  或用 `grep` 拼结构（那正是把工作集撑爆、把引用拼错的来源）。
- 若节点回报「索引缺失/损坏」：**由你重建**，不要让 4 个节点各自重建（并发写同一索引文件会互相踩）。

## 第二步：用 `workflow` 声明 DAG

- `ch02` `ch03` `ch04` `ch05`：**无依赖，并行**。每个 node 的 task 只需短短两句：
  「读 `.scratch/daluo-self-review/prompt-v2-standards.md` + `.scratch/daluo-self-review/prompt-chapters-02-05.md`
  里的**第 N 章**小节，严格按其中要求产出 `docs/chapters/NN-<slug>.html`；**只写这一个文件**」。
  文件各不相同、且都是**新建**，并行不冲突。
- `overview`：`dependsOn` = 那 4 个章节 node。**等 4 章都完成**再写 `docs/index.html`。

节点 task 里**不要**复述整份章节要求（子代理自己会读那两份文件）；把要点指清即可，否则你的 task 串会拖爆。

## 第三步：`overview` 只做地图（**不要通读全仓**）

- 先 `read_file docs/index.html`（覆盖写要求先读原文）。
- 用 `repo_graph stats`（按包分布）+ 每包一次 `repo_graph module <path>`（导出符号数、依赖数）
  搭出「仓库地图」：**每个模块一行**，把 **5 章的真链接**接上（第 1 章也有），
  并**删掉**尚未产出条目的「编写中」标记（此次之后 5 章全部产出 ⇒ 应清零）。
- 保留既有的导航条结构与样式 class（`docs/assets/style.css` **只读复用**，不要新建样式表）。

## 每章硬要求

见 `.scratch/daluo-self-review/prompt-v2-standards.md`（深度四件套 + 反直觉清单 + 版式 + 验收）。
本次额外：

- **只写自己的文件**：`docs/chapters/NN-*.html`。`docs/index.html` **只有 `overview` 节点**能改；
  `docs/assets/style.css` 与任何 `packages/**`、`spec/**` **只读**。
- 页脚基准 commit 写 **`3efdfa5`**（写错即假话）。
- 图内几何**零越界、零跨盒重叠**；`文件:行号` 必须是真读到的；拿不准写「未核实」，**不许编造**。
- **零 JS、零外部依赖**（不引 CDN、不引外部字体）。

## 关卡（父级收工时逐条走）

1. `node scripts/check-docs-site.ts` **必须 exit 0**，且报告 **5 个章节页**、「编写中」提醒 **0 条**。
   不过就修到过——闸挂了不算完成。
2. 用 `verify_work` 让独立验证者复核（它是独立会话、只读工具面）：**每章抽 ≥3 条 `文件:行号` 回源码**
   （引用存在 + 行号在界内 + 内容对得上）、SVG 几何、以及 **`<pre>` 摘录是否逐字一致**
   ——注意**闸不验摘录正文**（只验引用存在性与行界），这一段只能靠验证者自己写脚本兜。
3. 回报：每章 `字节数 / 图数 / 引用数`、闸输出、验证结论、workflow 的实际执行结果（哪些 node 完成/跳过）。

## 环境事实（省得你试错）

- `node_modules` 是**软链过来的**（索引器需要真依赖 `typescript`，否则 `node scripts/code-graph.ts` 直接
  `ERR_MODULE_NOT_FOUND`）。但**不要**跑 `npm test` / `npm run build`：本次是「读源码 + 写文档」，
  跑测试只会占满时间。`scripts/*.ts` 都可用 `node` 直跑（`node scripts/code-graph.ts`、`node scripts/check-docs-site.ts`）。
- 你的工具面里有 `repo_graph`（只读查询：`stats` / `module <path>` / `who-imports <path>` / `flow <symbol>`）。
  它**给位置、不给正文**——返回的 `文件:行号` 可直接引用，但**正文仍要自己读原文核对**。
- 诚实边界：只索引导出符号；`export {x} from` 记为 reexport（不是定义处）；解析不到的 import 标 ambiguous。

## 记档：不采用的形态

由 harness 侧并发起 N 个 run（每个一份快照），产物由外层汇总——那是把并行放在**产品之外**，
绕过了产品自身的编排能力，也少一次对 `workflow` 的真检验。**故用 workflow。**
