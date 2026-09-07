# 04 · 纪律基建（force hook / TODO / spec 组织）

Type: grilling
Status: resolved
Blocked by: 01

## Question

把 CLAUDE.md 的开发纪律落成**机制强制**（前代教训：sirius-base 靠手动、spec 行数与实现脱节、check FAIL 仍照提；CLAUDE.md 明令 pre-commit 强制，不许靠自觉）：

- **pre-commit 机制选型**：native git hook vs husky vs 其它；内容 = `npm test && npx tsc --noEmit` 全绿才允许 commit；失败时如何优雅拦截。
- **spec/ 组织**：骨架决策是否落 spec（单文件平铺？按域子目录？是否引入 ADR 目录？参考 01 报告里 sirius-base 平铺 spec 的成败）；「spec 与实现同 commit」在本 effort 的实际执行方式。
- **TODO.md**：首建与维护规则（CLAUDE.md：「每完成一项立即更新 TODO.md」）；当前空仓连基线都没建，基线 commit 策略。
- **根基线文件**：`.gitignore`、根 package.json private、README 骨架（技术栈声明、三原则摘要）是否需要首 commit。

## 交付

决策结论 → 落 spec + 基建文件（hook、TODO.md、.gitignore、根基线）+ **单独 commit**。

## Answer

**husky pre-commit + 最小 check + 契约同步后置**（用户确认）：
- 机制：husky（npm devDep，install 即激活）。pre-commit 内容 = 根 `npm run check` = `tsc --noEmit`（typecheck）`&& vitest run`（test），全绿才放行 commit。防前代「声明纪律无强制机关」。
- check 范围：**最小**——只 typecheck + test。不写 completeness 子串扫描（研究铁训：朴素 marker 误报 → 人人绕过）。
- spec 同步：骨架阶段靠「改架构先落 spec/ + 同 commit」约定 + TODO.md 勾选；**机器校验后置**到能力 spec 出现时，届时用「契约 zod 被代码引用」做天然同步，不靠行数标注。
- 基建文件：`.gitignore`、`TODO.md`（首建，每完成一项更新）、根 package.json private。
