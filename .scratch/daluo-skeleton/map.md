# 地图：大罗工程基座（daluo-engineering-skeleton）

## Destination

大罗（daluo）工程基座落地并可运行：改名后的 `@daluo/cordis` + `@daluo/cosmokit`（源码直跑，不预构建 lib），npm workspaces monorepo 布局，根 tsconfig 体系 + pre-commit 纪律（`npm test && tsc --noEmit` 全绿强制），spec/TODO 组织就绪。到达「能在其上开始写 SessionEvent 与内核」即止——**内核本体是下一张 map，不归本图**。

## Notes

- **领域**：TypeScript strict + noUncheckedIndexedAccess 的 npm workspaces monorepo；`@daluo/cordis` 为 fork 自 `@deepseek-ai/cordis@4.0.2` 的 vendor 源码（含 `@daluo/cosmokit`），自维护不 npm 依赖上游。
- **参考（只读对照，骨自造）**：`/Users/zhangzhi/Documents/myproject/sirius`（bun+turbo monorepo，被技术栈否定，学 hook/组织教训）、`/Users/zhangzhi/Documents/myproject/sirius-base`（npm workspaces + 平铺 spec，学其 spec 纪律与失守教训）。**禁止照搬**，CLAUDE.md 红线「参考不是基座」。
- **执行策略 override**（用户确认）：wayfinder 默认 plan-don't-do 被覆盖——本 effort **决策确认即执行**：resolve 每个决策 ticket 后直接落地对应工程代码并**单独 commit**，spec 与实现同 commit 同步，直到骨架真实可运行。遗留「TODO/stub/留口」= 未完成。
- **每 session 处理决策 ticket 时 consult skills**：grilling + domain-modeling（默认）。涉及模块接口/深化取舍时加 mattpocock-skills:codebase-design；需要读外部资源时用 mattpocock-skills:research。
- **语言**：与用户中文交流。
- **tracker 惯例**：map = 本文件；child = `issues/NN-<slug>.md`；`Type:` 行记类型（research/prototype/grilling/task）；`Status:` 行记 claimed/resolved；`Blocked by: NN, NN` 行 = 前置依赖；frontier = 无 Blocked by 指向未 resolved 者、未被 claim 的最小号。
- **本地 tracking 说明**：当前 git 空仓（0 commit），research 产出不做 throwaway branch，直接落 `.scratch/daluo-skeleton/research/` 作 ticket asset。

## Decisions so far

<!-- 索引：每个 resolved ticket 一行（gist + link），细节在 ticket 里 -->

- [前代工程骨架对照（sirius vs sirius-base）](issues/01-research-predecessor-compare.md)：sirius 源码内嵌 vendor+逐文件 @ts-nocheck、sirius-base npm cordis+205 处 import 渗透——两条 vendor 路各有副作用，daluo 独立 fork 包无前代先例需自定边界；两代都无「同 commit spec」成功先例（sirius-base 实为 feat+docs 回填）；**hook/check 若子串误报会退化成人人绕过，spec 标注靠手工估算即脱节**——04 的纪律设计要机器生成、03 的严格度要显式裁定。报告见 `research/01-predecessor-skeleton-compare.md`。
- [monorepo 布局与依赖契约](issues/02-workspace-layout.md)：**全收 `packages/*`**——cordis→packages/cordis、cosmokit→packages/cosmokit、内核→packages/core，改名 `@daluo/*`；根 = 私有协调壳（`workspaces:["packages/*"]`）；cordis 依赖 `@daluo/cosmokit: workspace:*`、`@standard-schema/spec` 唯一真包、删除 plugin-include/loader peer；exports 指 `src/*.ts` 源码直跑。
- [tsconfig 体系与 vendor 严格度边界](issues/03-tsconfig-regime.md)：**逐文件 `@ts-nocheck` + 单一严格 tsconfig**（sirius 路）——根 base = strict+noUncheckedIndexedAccess+bundler+noEmit；vendor 15 文件顶部 @ts-nocheck 仍留 include；core 用 `declare module` 补 cordis ctx/事件类型（研究确认是 cordis DI 骨架绕不开的接缝）。
- [纪律基建（force hook / TODO / spec 组织）](issues/04-discipline-infra.md)：**husky pre-commit** 跑 `npm run check`（typecheck+vitest 全绿才放行）；check 最小化、**不写子串 completeness 扫描**（防误报→绕过）；spec 机器校验后置到能力 spec（用契约 zod 被代码引用做天然同步，不靠行数标注）；建 .gitignore、TODO.md。
- [fork 改名落地执行（@daluo/*）](issues/05-rename-fork.md)：commit `4861d8a` 落地整副骨架——packages/* 布局 + 改名 + @ts-nocheck 豁免 + 根 tsconfig/协调壳 + husky pre-commit + core smoke；**拦截验证通过**（坏测试被 pre-commit 拒、恢复后全绿）。spec/engineering-skeleton.md、CLAUDE.md 目录、TODO.md 同 commit 同步。vitest 改根统一跑（修正：core 内跑找不到根配置）。

**地图完成**：5 张 ticket 全部 resolved，destination（工程基座落地可运行）已达——仓库可 install/typecheck/test/pre-commit 全绿，`packages/core` 就绪可写 SessionEvent。内核开发转入 spec+tdd 主链（to-spec → tdd），本图归档。

## Not yet specified

<!-- 尚不能规范成 ticket 的雾，frontier 推进后逐渐 graduate -->

- 内核包确切命名与 `packages/` 内部形态（`@daluo/core`?）——等 02 布局时定，若清晰则直接进 ticket。
- lint/format（oxlint / biome / prettier）是否入骨架、用谁——CLAUDE.md 未强制，等 01 对照报告看前代取舍后再定是否规范。
- spec/ 目录的命名与索引约定、是否引入 ADR——01 对照后毕业进 04 或 05。
- fork 源码将来被修改时如何守 cordis 语义（防止 vendor 被 daluo 渗透）——远雾，非本 map。

## Out of scope

<!-- 超出 destination 的工作：此处关闭，永不 graduate，destination 重画才回归 -->

- 内核本体：事件契约 `SessionEvent`、steps 调度器、JSONL 持久化、决策点体系 —— 工程基座之后的新 map。
- 完整产品层：CLI / TUI / server / provider 生态。
- CLAUDE.md 与三原则文本本身的重写（已存在，是基座依据而非成果）。
