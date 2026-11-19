# lint / format 闸（`check:lint`）

> 状态：**accepted（已实现）**。实现 `scripts/check-lint.ts` + 基线 `scripts/lint-baseline.json`；
> 判据 `packages/core/test/scripts/lint-gate.test.ts`；注册表（`spec/gate-red-proof.md`）逐条登记。

## 缺口

本仓有 typecheck + 十几道结构闸，但**没有 lint/format**：`var`、显式 `any`、未使用的局部声明、
行尾空白、tab 缩进、文件末尾缺换行——单看每处都不致命，积累起来让代码变锈，而**没有任何判据**能拦。
若存把 lint/format 放进工程闸；本仓**不引 ESLint/Prettier 依赖**（另一套工具链 + 几百条配置，
且首次格式化整个仓库会造出不可评审的巨型 diff），改为用 **TypeScript 自己的 AST + 文本规则**做
五条确定判据，并用**基线棘轮**处理存量。

## 判据（六条规则）

| 规则 | 判法 |
|---|---|
| `no-var` | AST：`VariableDeclarationList` 无 `BlockScoped` 标志 |
| `no-explicit-any` | AST：`AnyKeyword` 类型节点 |
| `no-unused-local` | AST：局部声明（const/let/function/class/interface/type/import 绑定）在文件内**一次都没被引用**（子串口径出现次数 ≤1；导出声明与 `_` 前缀跳过） |
| `no-trailing-whitespace` | 文本：行尾有空白 |
| `no-tab-indent` | 文本：行首 tab |
| `needs-final-newline` | 文本：末尾缺换行 |

**受检面**：`packages/*/src/**/*.ts` + `scripts/**/*.ts`；排除 vendored fork（`packages/cordis`、
`packages/cosmokit`）、`packages/web`、`*.generated.ts`、`*.d.ts`、测试目录。
**受检文件数下限** `MIN_文件 = 400`（低于它 = 闸失效 exit 2：空集上的通过不是检查通过）。
**根 = 当前工作目录**：夹具（`gate-registry.ts`）把 cwd 指到临时仓根，测的是同一份逻辑。

## 基线棘轮（`scripts/lint-baseline.json`）

- 基线 = `{ "规则 文件": 允许条数 }`（**按文件×规则计数**，不含行号——行号会随编辑漂，计数不会）；
- 闸只报**超出基线**的新增；基线里已消失的条目会提示「可跑 `--write-baseline` 收敛」；
- `node scripts/check-lint.ts --write-baseline` 重写基线（只应在 `git diff` 里看到「收紧」）。
- **边界（如实记）**：计数式基线很粗——某文件存量 20 条未使用导入时，再加 1 条不会红（只是 21≤20？
  不会：超过即红，故**每文件每规则的总数**是硬上限）。真正的收敛路径是逐步 `--write-baseline` 降数字。

## 退出码

`0` 通过 / `1` 有新增违规（点名 `文件:行 [规则] 说明`）/ `2` 闸自身失效（受检文件数低于下限、
基线读不出来/条目非法、AST 解析失败）。

## 红证明（`spec/gate-red-proof.md` 的注册表要求）

夹具：400 个 `export const`（喂饱受检面下限）+ 注入 `var x: any` + `const unused = 1` ⇒

```
✗ lint 发现 4 处新增违规（受检 401 个文件；存量已在 lint-baseline.json 入账）：
  packages/core/src/bad.ts:1 [no-var] 用 const/let 代替 var
  packages/core/src/bad.ts:1 [no-explicit-any] 避免显式 any（写清形状或用 unknown）
  packages/core/src/bad.ts:1 [no-unused-local] 局部声明「x」没有被引用
  packages/core/src/bad.ts:2 [no-unused-local] 局部声明「unused」没有被引用
exit=1
```

合法样本（同夹具去掉违规文件）⇒ exit 0。这两条由 `scripts/check-gates.ts` 每次全量重跑。

## 边界（不做的事）

- **不是格式化器**：本闸只拦「新增退化」，不做自动改写（格式化整个仓库另立决定）。
- **不是完整 ESLint**：只覆盖六条确定性规则；`no-unused-local` 是子串口径（注释/字符串里的同名算
  「用过」）——**宁可漏报，不误伤**。
- 存量违规**已入基线**（36 条汇总，233 处未使用声明 + 2 处显式 any）：本闸的意义是「不再变多」，
  不是「今天全清」。
