# 05 · fork 改名落地执行（@daluo/*）

Type: task
Status: claimed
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
