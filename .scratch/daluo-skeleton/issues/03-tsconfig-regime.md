# 03 · tsconfig 体系与 vendor 严格度边界

Type: grilling
Status: resolved
Blocked by: 01

## Question

钉死 tsconfig 体系，尤其 **vendor fork 的严格度边界**（daluo 自身 strict + noUncheckedIndexedAccess 零容忍，而 fork 自上游的 cordis/cosmokit 源码在它们自己的 tsconfig 里关闭了多项 strict——两者冲突时如何处理）：

- **根 tsconfig.base.json**：现缺失，`cordis/tsconfig.json` 等 extends `../../tsconfig.base.json` 落空。base 内容、放置、被哪些子包 extends。
- **vendor 豁免策略**：fork 源码是（a）保持上游宽松的 tsconfig、（b）收严到 daluo 标准、还是（c）隔离在独立 tsconfig 树并显式声明「vendor，不计 typecheck 零容忍」？typecheck 零容忍的适用范围是核心代码 only 还是全仓含 vendor？
- **内核代码 base**：packages/* 的 tsconfig 从 base 继承 strict 全开；test 目录是否纳入。

## 交付

决策结论 → 落 spec + tsconfig.base.json + 各包 tsconfig + `npx tsc --noEmit` 0 错误（全仓 or 声明范围内）+ **单独 commit**。

## Answer

**逐文件 `@ts-nocheck` + 单一严格 tsconfig**（用户确认，sirius 已验证路线）：
- 根 `tsconfig.base.json`：`strict + noUncheckedIndexedAccess + verbatimModuleSyntax + moduleResolution: bundler + allowImportingTsExtensions + noEmit`（daluo 零容忍标准，供所有包 extends）。
- vendor 豁免 = fork 源码文件（cordis 9 + cosmokit 6 = 15 文件）顶部加 `// @ts-nocheck // vendor: 上游宽松源码，daluo 严格 tsconfig 下豁免，运行时 smoke 验证`，仍留在 include 集内。
- 类型契约：用方（packages/core）在严格文件里 `declare module` augmentation 补 cordis 的 ctx/事件类型——研究确认这是 cordis 做 DI 骨架绕不开的接缝。
- `npx tsc --noEmit` 0 错误适用范围 = 全仓（含 vendor 文件，但被 @ts-nocheck 豁免）。
