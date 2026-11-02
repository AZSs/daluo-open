# 完整度门（G10-08）

> 状态：**accepted（已实现）**。对应 `TODO.md` 的 `G10-08`。
> 目标：把 `CLAUDE.md` 提交前检查清单第 3 条——“无 TODO / 留口 / 后续接 / 精简版 / stub 残留”
> ——从**人手 grep**变成机械闸，防“声称完成却留口”。

## Problem Statement

sirius-base 的 `scripts/check-completeness.mjs` 用**朴素子串扫描**：

```js
const MARKERS = ["留口", "后续接", "待实现", "精简版", "TODO", "FIXME", "stub"]
```

这对它的源码可行，但对本仓不行：

- `TODO_WRITE` 是**工具名**（进度清单工具），不是“待办”；
- `TODO.md` 是**证据文件**，不是“待办”；
- `stub` 是已实现的技术名词（结果预算 stub / 去重 stub），不是“占位实现”；
- 页面字符串里可以合法出现 `TODO`（工具状态标签）；
- vendored `cordis` / `cosmokit` 里有上游自己的 `TODO`，不由本仓消化。

如果直接抄，本仓会一次报几十条假阳性，最后只能靠白名单越加越多，
闸就没人信了——这正违背 `spec/engineering-skeleton.md` 里“**不写 completeness 子串扫描**”的教训。

## Solution

`scripts/check-completeness.ts`。

### 1. 只扫注释，不扫字符串/标识符

用 TypeScript scanner 拿**真正的注释区间**，不是逐行子串匹配。

这消掉了：

- 字符串里的 `TODO`（页面文案、工具提示）；
- 标识符里的 `TODO_WRITE` / `TODO_TOOL_NAME`；
- 普通 `stub` 函数名 / 变量名。

### 2. TODO 用词边界 + 排除文件引用

```ts
/\bTODO\b(?!\.md)/
```

- `TODO_WRITE`：`_` 是 word char，`\bTODO\b` 不命中；
- `TODO.md`：是文件引用，不算违规；
- 注释里的裸 `TODO`：命中。

### 3. `stub` 只有带“未完成语义”才算违规

本仓里 `stub` 有两种含义：

- **技术名词**：结果预算 stub、去重 stub（已实现）；
- **占位实现**：`stub for now`、`temporary stub`、`未实现 stub`。

规则：

```ts
const STUB_MARKER = /\bstub(?:bed)?\b/i
const STUB_INCOMPLETE_CONTEXT =
  /not implemented|未实现|待实现|后续|以后|暂时|for now|placeholder|先\s*(?:stub|占位)/i
```

只有**同时**满足两个条件才报。

### 4. 受检面与排除

**受检**：

- `packages/core/src`
- `packages/cli/src`
- `packages/server/src`
- `scripts/`

**排除**：

- `node_modules/`
- `dist/`
- `test/`
- `packages/cordis/`、`packages/cosmokit/`（vendor fork，上游 TODO 不由本仓消化）
- `scripts/check-completeness.ts` 自身（它要**解释**这些词，不能拿它们当违规；识别能力由自检钉住，不是绕过）

**扫描文件数下限**：150。少于下限即判**闸门失效**（空集上的“无残留”是真命题，不是通过）。

### 5. 闸门自检

启动时先跑三组样例，**不能证明自己能红就不扫**：

1. `// TODO: finish this` ⇒ 必须红；
2. `// stub for now` ⇒ 必须红；
3. `TODO.md` 引用、`TODO_WRITE` 标识符、字符串里的 `TODO` ⇒ 必须不红。

自检失败 ⇒ exit **2**（闸门失效），与“发现违规”的 exit **1** 区分。

## 退出码

- `0`：通过；
- `1`：发现违规；
- `2`：闸门自身失效（自检没红 / 扫描面低于下限）。

## 接入

`package.json`：

```json
"check:completeness": "node scripts/check-completeness.ts",
"check": "npm run typecheck && npm run check:erasable && npm run check:completeness && npm run check:site && npm test"  // check:templates 已于 P6 退役（spec/web-frontend.md）
```

这意味着它进了 **pre-commit**（husky → `npm run check`）。

## 判据

1. 本仓当前源码（含 `TODO_WRITE`、`TODO.md`、`stub` 技术名词、页面字符串里的 `TODO`）⇒ **不误报**；
2. 已知违规样例 `// TODO: finish this` ⇒ 红；
3. 已知违规样例 `// stub for now` ⇒ 红；
4. 已知合法样例 `TODO.md` / `TODO_WRITE` / 字符串 `TODO` ⇒ 不红；
5. 扫描文件数低于 150 ⇒ exit 2（防“空集永远绿”）。

## 变异

- **M-A**：把 `\bTODO\b(?!\.md)` 放宽成子串 `TODO` ⇒ `TODO.md` / `TODO_WRITE` 误报（闸变噪声）；
- **M-B**：去掉 `stub` 的“未完成语义”约束 ⇒ `persisted-output stub` 等技术名词全部误报；
- **M-C**：去掉文件数下限 ⇒ 空集也能“通过”（闸失效）。
