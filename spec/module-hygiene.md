# 模块卫生闸（`check:hygiene`）：依赖声明 ⇄ 源码 import 双向穷尽 + 消费者检查

> 状态：**accepted（2026-10-14 落地）**。来源：`TODO.md` 的 `G10-09`（上游参照 = dsh 的
> `test:coverage` / `duplication`（jscpd）/ `hygiene`（publint + 依赖/消费者检查），
> 实读出处 `.scratch/agent-gap-research/F-dsh-sirius.md:209`）。

## Problem Statement

`G10-09` 原样是一句话三个工具：**分片覆盖率门 + 重复度门（jscpd）+ hygiene（publint/依赖/消费者检查）**。

**2026-10-14 用户拍板：不引这三个 devDependency。** 理由逐条落在本仓既有取向上
（`spec/tech-stack.md` 连 tree-sitter 都否掉、改用已有的 TS 编译器 API；本仓 `dependencies` 为空、
devDeps 只有工具链五个）：

- **覆盖率器**：本仓 4079 条判据里大量是**真跑**（起子进程 / 真 git / 真 PTY），per-file 100% 这种口径
  本仓达不到也不该追（点名巨石、真环境分支注定有洞）；它剩下的价值「找出从没被执行过的文件」
  可由**孤儿模块检查**拿到大半。
- **jscpd**：`G10-30` 那次实测结论是**本仓未发现同类重复实现**（三处锁各司其职）⇒ 现在引它检测不出东西。
- **publint**：`G10-16` 已裁定「**当前无发布需求**」⇒ 发布物检查现在没有消费方。

⇒ `G10-09` **收窄成自写半边**（本文件），三个工具各记**触发条件**（见文末）。

## Solution

### 决策 1：复用已有的编译器级抽取器，不重造

说明符从 `scripts/code-graph.ts` 的 `extractFile` 抽（架构闸 `check-architecture.ts:102` 同款）——
**注释是 TS 的 trivia、不进 AST**，所以「注释里写了 `import '@x/y'`」不会误报；静态 / 动态 `import()` /
`require()` / `import type` 四种形态它都收（本仓 `@trycua/cua-driver` 与 `@xterm/headless` 正是**动态 import**）。

### 决策 2：四条判定

| 判定 | 口径 |
|---|---|
| **P1 幽灵依赖** | `packages/<包>/src` 里 import 了一个**没写进该包 package.json** 的包（`dependencies` ∪ `devDependencies` ∪ `peerDependencies`）。相对路径 / `node:*` 不算 |
| **P2 僵尸依赖** | **分两级**（见决策 3） |
| **P3 孤儿模块** | `src` 下的文件**既不是入口、也没被任何文件 import**；根 = `exports` 目标 ∪ `bin`/`main`（`./dist/x.js` → `src/x.ts`）∪ 包内 `index.ts`/`internal.ts` |
| **P4 入口不存在** | `package.json` 的 `exports` 指向的文件不在磁盘上 |

### 决策 3：P2 **分两级**（这是本片唯一的设计难点）

`packages/cli` 的 `dependencies` **不是手写的** —— `scripts/build.ts` 的 `externalDeps()` 把
「bundle 后产物真正会 import 的外部包」（所有 workspace 包的非 `@daluo/*` 依赖的并集）算出来，
由 `syncCliDependencies` **自动写回**。那些外部包**在 cli 自己的源码里当然找不到**（是 bundle 进来的
core / cordis 在用）。若按包判僵尸，第一天就会误报 5 条。

所以：**workspace 兄弟包（`@daluo/*`）按包查**（人手写的，没用到就是没用到）；
**外部 npm 包按全仓查**（全仓都没人 import 才算僵尸）——既避开 bundle-externals 的机制，
又照样抓死重量。

### 决策 4：闸门按本仓范式自证

- **内建自检**：好样本不红、四类坏样本各自必红，任一不过 ⇒ `exit 2`；
- **扫描面下限**：`6` 个包 / `200` 个 ts 文件（真实值 6 / 643）——空集上的「零违规」是真命题；
- **注册进 `scripts/gate-registry.ts`**（⇒ `check:gates` 每次真跑它一遍，塞违规样本必须拿到退出码 1）。

## 上线当天抓到的两处**真问题**（这是这条闸的价值证据）

| 包 | 问题 | 处置 |
|---|---|---|
| `@daluo/cli` | `src/serve.ts` import `@daluo/server`，但**没声明**（靠 workspace hoisting 侥幸能跑） | 加进 `devDependencies`（与同处已声明的 `@daluo/core`/`@daluo/cordis` 一致：都是 bundle 内联的） |
| `@daluo/core` | `dependencies` 里声明 `@daluo/cosmokit`，**src + test 一处都没 import**（真正用方是 `@daluo/cordis`） | **删**（`package-lock.json` 同步 `npm install --package-lock-only`） |

## 边界（如实记）

- **不做覆盖率**：没有 per-file 覆盖率数字（那是被拍掉的那半）；「没人读的代码」由 P3 抓。
- **不做重复度**：没有 jscpd 那种克隆检测；`G10-30` 的结论是本仓当前没有同类重复实现。
- **不做发布物检查**：`exports`/`files` 与产物的对账（publint 那半）留到首次发布前；本闸只保证
  **入口文件真的在**（P4）。
- **P2b 的口径是「全仓」**：某个包声明了外部包、而只有**别的包**在用 ⇒ 不算僵尸。这是为 bundle-externals
  让路的有意取舍（代价如实记：**单包级的死重量抓不到**）。

## 判据

`packages/core/test/scripts/module-hygiene.test.ts`（8 条）：当前树干净 / 扫描面下限 / P1（含 `node:` 与相对
路径的阴性对照）/ P2 两级（含「别的包在用 ⇒ 不算僵尸」的正控）/ P3 孤儿（含 `bin`/`main` 入口映射的正控）/
P4 入口缺失 / 相对说明符解析三种形态 / 闸自证。

**变异（真跑，逐条记实测结果）**：**M1** 去掉 P1 ⇒ **闸自检当场 `exit 2`**（「幽灵依赖没被判违规」
——自检逮住）；**M3** 去掉 P3 ⇒ **同样 `exit 2`**（「孤儿模块没被判违规」）；**M4** 把 P2b 退回
「按包查」⇒ **真树 `exit 1`**（cli 的 5 个 bundle-externals 立刻误报，正是这条两级口径要防的）；
**M2** 去掉 P2a ⇒ ⚠️ **第一轮实测竟然 `exit 0`**（自检里的「僵尸依赖」样本被 **P2b** 兜住了 ⇒ 分不出 P2a/P2b）
⇒ **补了一条自检样本**（兄弟包被别的包用着、本包没用：P2b 通过、P2a 必须报），之后再跑 **`exit 2`**。
这条洞本身如实留在这里：**自检要能区分同一判定里的两级**，否则「一级失效」会被另一级掩盖。

## 演进

- **2026-10-14**：新建本闸（`scripts/check-module-hygiene.ts` + 8 条判据 + 注册进闸注册表并接进 `check` 链）；
  `TODO.md` 的 `G10-09` 收窄勾选。三个工具各记**触发条件**：
  **覆盖率器** = 出现一次「整个文件从没被执行过」的逃逸缺陷时；**jscpd** = 出现一次真的重复实现时；
  **publint** = 首次发布前。
