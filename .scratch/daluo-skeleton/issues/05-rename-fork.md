# 05 · fork 改名落地执行（@daluo/*）

Type: task
Status: resolved
Blocked by: 02, 03

## Question

把 02/03 已确认的决策落到 fork 包上，完成改名适配（tech-stack「fork 后待适配」清单的机械化部分）：

- `cordis/package.json` + `cosmokit/package.json`：`name` → `@daluo/cordis` / `@daluo/cosmokit`。
- 两包 src 内 `import '@deepseek-ai/cosmokit'` 批量 sed → `@daluo/cosmokit`（cordis 8 处文件、含 type import）。
- `cordis` 的 dependency `@deepseek-ai/cosmokit: workspace:^` → `@daluo/cosmokit: workspace:^`；peerDependencies 里不 fork 的 `cordis-plugin-include` / `cordis-plugin-loader` 按 02 决策清理。
- `exports`/`main` 按「源码直跑」决策指向 `src` 或按 02 定案；tsconfig extends 按 03 的 base 修正。
- `npm install` 成功后 `npm test && npx tsc --noEmit` 全绿。

## 交付

改名后的 fork 包可被内核 workspace 引用、typecheck/test 全绿、**单独 commit**（本 ticket 是执行块：前置决策 resolved 后按 Notes 的执行策略直接落地）。

## Answer

执行完成，commit `4861d8a`（chore: 工程基座落地）。实际产出比 ticket 原标题（改名 fork）更大——按用户"快进落骨架"决定，把 02/03/04 的决策与 05 一并落地：
- cordis/cosmokit 移入 `packages/`，改名 `@daluo/cordis` / `@daluo/cosmokit`（src 内 import sed、版本号匹配 workspace 链接、删 plugin-include/loader peerDeps、exports → `./src/index.ts`）。
- 15 fork 文件头部 `@ts-nocheck`；根 `tsconfig.base.json` + 单一根 tsconfig + `vitest.config.ts` + 根协调壳 package.json。
- husky pre-commit = `npm run check`。**拦截验证**：故意改坏测试 → commit 被拒（`husky - pre-commit script failed (code 1)`），恢复后全绿——强制机关真生效，非纸面纪律。
- core smoke（`packages/core/test/smoke.test.ts`）：new Context / Service 子类 plugin / emit / dispose + `declare module` augmentation，验证 vendor 改名后跨包可用。typecheck 0 错、vitest 2 用例全绿。
- 同 commit 同步：`spec/engineering-skeleton.md`（决策 spec）、`spec/tech-stack.md`（fork 路径更新）、`CLAUDE.md`（目录图 → monorepo）、`TODO.md`（首建）。
- 一个执行中的修正：vitest 配置放根、各包不设 test script（core 曾设 `vitest run` 但 cwd 在包内找不到根配置，改为根统一 `vitest run`）。
