# 交给 daluo 的分析提示词（hicode-sandbox 双仓选型）

> 用法：cwd 设为 `D:/DesktopProjects/Nodejs`，把本文件正文作为 `daluo run "<prompt>"` 的 prompt。
> 目的：让 daluo 自己用 read/grep/glob/bash 取证，最后产出**一份**文档。
> 修订（2026-09-13）：①bash 已可用（sandbox 回落 shell 的 Windows bug 已修）——但**只能用相对路径**，
> 绝对路径/`cd <绝对路径>` 会被 policy 判定为逃逸工作目录并拒绝；②只允许产出一个文件。

---

分析两个代码仓库，判断**哪一个更有潜力、更有发展空间**，并把结论写成一份文档。

**两个仓库**（cwd 已是父目录 `D:/DesktopProjects/Nodejs`）

- A：`hicode-sandbox`（有 `.git`，`main` 分支）
- B：`hicode-sandbox-master/hicode-sandbox-master`（无 `.git`，是 master 归档快照）

两者是同一产品（HiCode Sandbox / ProCode Agent）的不同形态，最终只能留一个。

**范围与纪律（重要）**

- 只读这两个目录及其子目录。**不要**读 `D:/DesktopProjects/Nodejs` 下的其它兄弟目录（claudecode / daluo / deepseek-harness / sirius 等），glob/grep 一律限定在这两个路径内。
- **bash 里一律用相对路径**：`git -C hicode-sandbox log --oneline -12`、`find hicode-sandbox-master -name package.json | wc -l`。不要 `cd` 到绝对路径、不要在命令里写 `D:/...` 或 `/d/...`（policy 会拒，判为逃逸工作目录）。
- 不要执行 `pnpm install` / `npm install`（耗时且可能改动工作区）。
- 允许用 bash 取证（`git log/status/shortlog`、文件与行数统计、按目录 grep 计数等）。允许尝试构建/类型检查/测试，但每条命令必须带超时（例如 `timeout 180 ...`），失败就如实记录失败原因，不要反复重试、不要为了让结果变绿而改这两个仓库的任何文件。
- 不要修改 A / B 里的任何文件。**最终只允许产出一个文件**（下面那份报告）；若你用 workflow/子代理并行取证，子代理只返回文本、不得各自写文件，报告由你自己 `write_file` 落盘一次。

**要取证的点（按证据强弱取舍，不要求全做，但结论必须落在证据上）**

1. **身份与血统**：两者是什么关系（哪个是内部/上游态、哪个是开源/重构态）。A 用 `git log --oneline -20`、`git log --stat -5`、`git status -sb`、分支与提交时间取证；B 没有 git，只能从文件内容（包名 scope、脚本、CI 配置、模板占位、文件时间）取证。说清推断依据，严格区分「读到的事实」与「你的推断」。
2. **包边界与模块化**：workspace 组成（apps/packages 各是什么、是否内联折叠 vs 独立包）、包名与 scope（`@lcap/*` 这类内部 scope vs 公共命名）、依赖来源（公共 npm vs 私有 registry）、锁文件是否干净、包数量与目录规模（可用 `find`/`wc -l` 统计）。
3. **工程化与可维护性**：构建/类型检查/测试/lint 的配置与可运行性（有 `.husky`/lint-staged/commitlint/CI 吗）、CI 覆盖什么、有没有测试、能不能跑通（在超时内实测，失败如实记）。
4. **活跃度与演进势能**：A 的提交频率/最近提交都在做什么（`git log` 摘要即可，注意 `git shortlog -sn`、提交时间跨度）；B 无史可依时，用「配置是否被人动过 / 版本号 / 脚本完整度 / 是否有模板占位残留」间接判断。明确标注哪些是事实、哪些无从判断。
5. **扩展面**：哪一边更容易长出新能力（例如 B 有独立的 opencode-runtime 包与 extension server，A 把它们内联进了单体；这对「加运行时、加扩展、改协议」分别意味着什么）。
6. **风险**：各边最可能让项目走不下去的具体风险（内部 scope 依赖对外不可达、开源清理是否彻底、单体内联导致改动半径过大、无 git 史无法追溯、模板占位未填等）。

**产出（只写这一个文件）**

- 路径：`hicode-sandbox-选型分析.md`（相对路径，落在 `D:/DesktopProjects/Nodejs/` 下）
- 结构：①一句话结论（选哪个）②结论依据（分点，每条都要有文件路径/命令行输出/提交号之类的可核对证据）③两边对比表（维度 × A × B）④选中的那一边接下来最该做的 3 件事 ⑤不确定项与无法取证的点（如实列出，不要编）
- 语言：中文。风格：结论先行、证据说话、不吹不贬。
- 如果证据不足以支撑「哪个更有潜力」，就明说不确定，并列出「再补什么证据就能判」——不要为了给出结论而猜。

写完文件后，按完成契约显式声明完成（`goal update status=completed`），并在最终回复里给出结论那一句话。
