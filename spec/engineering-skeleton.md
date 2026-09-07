# 大罗工程基座（engineering skeleton）

> 决定 daluo 从空仓到「能写内核」的工程组织。source：wayfinder 地图 `.scratch/daluo-skeleton/` 的 ticket 01–05（sirius / sirius-base 只读对照研究见 `research/01-predecessor-skeleton-compare.md`）。

## 决策

1. **npm workspaces monorepo，全收 `packages/*`**。
   - cordis/cosmokit fork 移入 `packages/cordis/`、`packages/cosmokit/`，改名 `@daluo/cordis` / `@daluo/cosmokit`；内核为 `packages/core`（`@daluo/core`）。
   - 根 `package.json` = 私有协调壳（`@daluo/daluo`，`workspaces: ["packages/*"]`），scripts 委托。
   - 依赖解析：fork 之间用版本号匹配（npm 不解析 `workspace:*` 写法）→ `@daluo/cosmokit: 0.1.0`；cordis 删除不 fork 的 `cordis-plugin-include` / `cordis-plugin-loader` peerDeps；`@standard-schema/spec` 为唯一 npm 真包依赖。
   - 源码直跑：`exports` 指向 `./src/index.ts`，不预构建 lib（tech-stack 定案）。
   - 依据：sirius-base（单包 + spec 纪律，本仓最贴参考）与 sirius（bun+14 包，被技术栈否定）的组织教训；「fork 独立成包」无前代先例，取 monorepo 一管到底的最小复杂度。

2. **tsconfig：单一严格 base + vendor 逐文件 `@ts-nocheck`**（sirius 路线）。
   - 根 `tsconfig.base.json`：`strict + noUncheckedIndexedAccess + verbatimModuleSyntax + moduleResolution: bundler + allowImportingTsExtensions + noEmit`。
   - fork 源码 15 文件（cordis 9 + cosmokit 6）顶部 `// @ts-nocheck`，仍留在根 include 集内。
   - 类型契约：用方（core）以 `declare module '@daluo/cordis' { interface Events {...} }` augmentation 补事件/ctx 类型——研究确认这是 cordis DI 骨架绕不开的接缝。
   - 依据：sirius 逐文件 @ts-nocheck + smoke 兜底已验证；sirius-base 的 npm include 隔离路在此不适用（fork 已独立成源码包）。`npx tsc --noEmit` 0 错误适用范围 = 全仓。

3. **纪律 hook：husky pre-commit**（只拦 commit，防前代「声明无强制」）。
   - pre-commit 内容 = 根 `npm run check` = `tsc --noEmit && vitest run`，全绿才放行。
   - check 最小化：**不写 completeness 子串扫描**——研究铁训：朴素 marker（stub/TODO）误报会退化成人人绕过（sirius-base HEAD 即 FAIL 照提）。
   - 依据：sirius 只有 pre-push 且 CI 全 `if:false` 禁用、sirius-base 无任何 hook——两代都缺 commit 级强制；CLAUDE.md 明令 pre-commit 强制。

4. **spec 同步纪律（skeleton 阶段）**：改架构先落 `spec/` + 同 commit 同步；TODO.md 每完成一项更新。机器校验后置到能力 spec（SessionEvent 阶段用「契约 zod 被代码引用」做天然同步，不靠行数标注——研究铁证：complete-gap 手工估算全面失真）。

## 遗留（不在本 spec 范围）

- 事件契约 `SessionEvent`、fold、steps 调度器、JSONL 持久化 → 下一张 map / spec+tdd 阶段。
- lint/format（oxlint / biome）入骨架 → 未定，待能力开发前再定。
