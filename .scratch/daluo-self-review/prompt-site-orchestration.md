# 任务：站点 6 件产物按**并行编排**产出（编排层任务书）

**背景**：一套文档 = 5 个章节页 + 1 个总览页。**5 章互不依赖**（各是一个独立页面），**总览依赖各章**
（它是地图）。单跑串行做 6 页 ≈ 6× 墙钟——正确形态是**并行 fan-out + 依赖 join**，正是 `workflow` 的形态。

## 形态：一次 run 内用仓库自己的 `workflow` 声明 DAG

- `ch01` … `ch05`：**无依赖**，并行。每章由子代理（`subagent`，workflow node 即用它）写自己的文件
  `docs/chapters/NN-<slug>.html`——**各自独立文件，互不覆盖**（新建文件，无需 read-first 门）。
  每章的深度与设计标准见 `.scratch/daluo-self-review/prompt-v2-standards.md`；章节要点见
  `prompt-ch01-v3.md`（第 1 章）与 `prompt-chapters-02-05.md`（第 2–5 章）。
- `overview`：**`dependsOn: [ch01..ch05]`** → 在全部章节就绪后写 `docs/index.html`：**只做地图**——
  用 `repo_graph stats` 的**按包分布** + 每模块一行（`repo_graph module` 取导出符号数/依赖数）+ 各章真链接，
  **不再通读全仓**。

## 硬性

- **每章只写自己的文件**（`docs/chapters/NN-*.html`），总览只改 `docs/index.html`；样式表只读复用。
- 收工跑 `node scripts/check-docs-site.ts` **直到 exit 0**：此时 5 章都在，总览里各章的「编写中」标记
  应**全部变成真链接**（`charts` 计数 0/5 → 5/5），图内几何与 `X.ts:NN` 引用真实性都过。
- 页脚基准 commit 写本次快照的 commit（写错即假话）。
- 子代理回报的 `文件:行号` **仍要父级自己核**（独立验证 ≠ 免核验）：收工前逐章抽查至少 3 条引用回源码。

## 备选（不采用，仅记档）

由 harness 侧**并发起 N 个 run**（每个一份独立快照），产物由 harness 汇总——那是把并行放在**产品之外**，
绕过了产品自身的编排能力，也少了一次对 `workflow` 的真实检验。**故优先用 workflow**。
（本任务书本身就是该指引的验收：若模型据此真去声明 DAG 并行 fan-out，说明「多工件产出」这条补对了。）
