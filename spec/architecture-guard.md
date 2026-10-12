# 架构边界闸（architecture guard）

> 状态：**accepted**。把「包与包之间谁可以 import 谁」从**约定**变成**可执行的闸**（`G10-04` + `G10-12`）。

## Problem Statement

本仓是 npm workspaces monorepo，包之间有**事实上的层次**（`cosmokit`/`protocol` 是叶子，`cli` 是装配根）。
但这条层次**没有任何机械阻力**：谁在 `packages/core/src` 里写一行 `import ... from '@daluo/server'`，
今天不会有任何东西拦下来 —— 直到某天打包出现循环、或 `core` 的单元测试因为拖进 `server` 而变慢才被发现。

同一件事在**包内**已经有人守了：`spec/no-second-truth.md`（`G3-35`，`ca84b04`）落了一条「依赖方向守卫」，
但它的面是 **`packages/core` 内**，解析器只跟**相对**说明符（`packages/core/test/no-second-truth.test.ts:61-63`
的 `\.[^'"]+`），**跨包裸说明符 `@daluo/*` 根本不在其内**；其 Out of Scope 第 3 条逐字写着
「**跨包**的依赖方向（如 `cli` → `server`）：本片的「真相路径」全在 `packages/core` 内」
（`spec/no-second-truth.md:166`）。**跨包这一面至今为零。**

同族的度量闸已经先走一步：`spec/source-budget.md`（`G10-05`）落了单文件体积棘轮，并在自己的
Out of Scope 里**把它推迟给本条**（`:127`「**`G10-12` 架构护栏测试**（双向依赖方向、锁定唯一构造点）：
同上，是结构约束不是度量」）。本片补的正是这个洞。

**实测现状（本片勘察，探针 `.scratch/g10-12-2026-10-12/probe-graph.mjs`）**：包级依赖边只有 7 条
（`cordis→cosmokit`、`core→cordis`、`server→cordis/core`、`cli→cordis/core/server`），**无环、层序合规、
subpath 全在目标包 `exports` 里** ⇒ **性质已经成立，缺的是判据** —— 与 `no-second-truth` 一模一样的处境。

## 参考语义（逐条带出处）

- **被机械化的红线** —— `CLAUDE.md:53`：「禁止为决策点引入第二套 DI——唯一 DI 是 `@daluo/cordis`，
  不引 Effect-TS、不自实现分发器。」
- **同族闸的形态（照它写，不发明新形态）** —— `scripts/check-source-budget.ts`：
  `:203` 内建自检（塞违规样本必须红）、`:243` 扫描面塌陷当闸门失效（`exit 2`）、
  判定逻辑做成**导出的纯函数**（`evaluateBudget` / `evaluateRatchet` / `tightenLedger`）、
  `:297` 只在**被直接执行**时跑闸（判据要 `import` 本模块拿纯函数）。
- **棘轮的语义** —— `spec/source-budget.md:82-84`：「账本是一份**可以被编辑的文件**。『只降不升』若只靠
  人守，它就不是闸。对照 `HEAD` 里的账本，判的正是『这次提交相对上一次提交，有没有偷偷放宽』。」
- **闸的判据形态** —— `packages/core/test/scripts/source-budget.test.ts`：跑**真脚本**断言**真退出码**
  + 动态 `import` 断言**纯函数**行为 + 专门一条 `exit 2` 的用例 + 一条**真 git fixture** 钉棘轮的接线。
- **策略写成数据文件 vs 常量的判据** —— `spec/source-budget.md:52-54`：**纪律**写成常量（`check-completeness.ts`
  的 `ROOTS`）、**现状快照**进数据文件（`source-budget.json` 的巨石 ceiling）。本片的层序与禁用依赖
  都属**纪律**，但仍落成数据文件 —— 理由见决策 2（它同时承担**强制声明**的职责）。
- **不提供「受检面开关」** —— `spec/source-budget.md:78-80`：「一个能把面指到子目录的开关**本身就是绕过口**
  ⇒ 自证的办法是让判据在**临时 fixture 目录**里跑这个闸（换 `cwd`），而不是给闸开一个开关。」
- **说明符抽取已有编译器级实现** —— `scripts/code-graph.ts:91` `extractFile(path, content): ParsedFile`
  （真 TS 编译器 API，注释是 trivia；覆盖 `import type` 与 `import('x').T` 类型位置）。
- **包级解析的先例** —— `scripts/code-graph.ts:62-71` `resolveSpec` 把 `@daluo/<pkg>[/<sub>]`
  映射到 `packages/<pkg>/src/...`（本片只需**包级**方向，用不到它的文件级解析）。

## Solution

### 决策 1：闸落 `scripts/`（与 `G10-05` 同族），接进 `npm run check`

`scripts/check-architecture.ts` + `package.json` 新增 `check:architecture`，插进 `check` 链。

⚠️ **与 `no-second-truth` 决策 1 的分歧（如实记）**：那条写「依赖方向属**测试层**」。本片**不照做**，理由：
`no-second-truth` 守的是**包内一条语义不变量**（真相路径不知道索引的存在），适合测试层；
本片是**仓级工程基建**（策略数据 + 扫描面 + 退出码 + 与 `check-source-budget.ts` 同族），适合 `scripts/`。
两者面不同、形态可以不同 —— 但**这一点必须写下来**，不能装作没有分歧。

### 决策 2：策略是数据文件，且**每个包必须在策略里声明层**

`scripts/architecture-policy.json`：

- `layerOrder`：**下标即层号**（下标小 = 更基础）。本片：
  `["cosmokit", "protocol", "cordis", "core", "server", "cli"]`。
- `forbiddenDeps`：禁用依赖（裸包名或 scope）。本片：第二套 DI 的常见实现（`effect` / `@effect` /
  `inversify` / `tsyringe` / `awilix` / `typedi`），依据 `CLAUDE.md:53`。
- `notes`：流水 —— 每一次「松动」一条记录 `{date, kind: 'drop-layer'|'allow-dep', target, reason?}`。
  `kind` 只有两种，因为**只有这两件事是松动**（见决策 4 的 P5）。

**为什么它同时是「强制声明」而不是绕过口**：受检面写成 glob（`packages/*/src`，新包默认入面），
而判定里有一条 **P0：包不在 `layerOrder` 里 ⇒ 违规** ⇒ 新开一个包**必须显式声明它属于哪一层**，
否则闸红。这与 `source-budget.json` 的 `files` 刚好相反（那里靠红线兜底），本片由一个**必答题**兜底。

### 决策 3：说明符抽取**复用 `code-graph` 的编译器级实现**，不自写正则

`import { extractFile } from './code-graph.ts'`。三个理由：

1. **剥注释由结构保证**：注释是 TS 的 trivia，不进 AST ⇒ 不会把注释里的 `@daluo/*` 当成依赖。
   这不是「顺手」，是**必需** —— 实测 `packages/core/src/index.ts:2` 与 `internal.ts:2` 的**注释**里
   就写着 `@daluo/core`，自写正则会凭空多出 `core → core` **假自环**（探针 `probe-extract.ts` 实测：
   复用 `extractFile` 后该文件抽出的包级说明符仅 `["@daluo/cordis"]`）。
2. **覆盖面**：`extractFile` 同时收静态 import / 再导出 / 副作用 import / 动态 `import()` / `require()` /
   类型位置的 `import('x').T`（`:150-165`）。自写正则要重造这五种。
3. **不引新依赖、不抄第二份逐字符解析**：`typescript` 已在根 `devDependencies`（`scripts/code-graph.ts` 在用）。

### 决策 4：五条判定（P0–P4）+ 一条策略棘轮（P5）

对**每一条包级边** `from → to`（由 `packages/<pkg>/src/**/*.ts` 里的说明符汇总而来）：

- **P0 未声明层**：`from` 或 `to` 不在 `layerOrder` 里 ⇒ 违规。
- **P1 层序越界**：`层(from) <= 层(to)` ⇒ 违规。**只能严格下行** —— 同层也算越界：真需要平级互引
  说明层划粗了（拆细或合并），而「互相依赖」本身就是 P2 要抓的环。
- **P2 依赖成环**：包级图存在环（含自环）⇒ 违规，打印环路径。
- **P3 未公开的深导入**：`@daluo/<pkg>/<sub>` 的 `./<sub>` **不在**目标包 `exports` 的键里 ⇒ 违规
  （例：`@daluo/core/src/foo` 违规；`@daluo/core/internal` 合规，`core.exports` 里有 `"./internal"`）。
- **P4 禁用依赖**：说明符等于 `forbiddenDeps` 里的某项、或以 `<项>/` 开头 ⇒ 违规。
- **P5 策略被无声松动**：与 `HEAD` 那一版的策略比，某包从 `layerOrder` **消失**、或某项从
  `forbiddenDeps` **消失**，却没有 `notes` 里对应的 `drop-layer` / `allow-dep` 条目 ⇒ 违规。
  **收紧一律自由**（新增包、新增禁用依赖不需要留痕）。取不到 `HEAD` 版策略（首次引入该文件 /
  副本里没有 `.git`）时**跳过 P5 并如实打印原因**，不静默。

**退出码**：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。

### 决策 5：扫描面下限（空集上的「零违规」是真命题）

对齐 `check-source-budget.ts:243-249` 与 `no-second-truth.test.ts:122-133`：扫到的**包数 < 6**、
**包级边数 < 5**、或**源文件数 < 200** ⇒ `exit 2`（不是「检查通过」）。
三个数各堵一个静默面：包数堵「`读导出表` 塌陷」、边数堵「抽取器返空」、文件数堵「受检面写错」。

### 决策 6：内建自检（「规则必红过」内建为**每次运行的启动条件**）

`selfTest(判定)` 照 `check-source-budget.ts:203`：判定函数是**普通函数参数**（不是命令行开关 ⇒ 外部绕不过）。
**上行依赖**样本必须被判违规、**下行依赖**样本必须不被判违规，任一不过 ⇒ `exit 2`。

## 边界（本片**不做**，各附理由）

1. **不提供 `--changed`（只查改动面）**：这正是一个「把受检面指小」的开关 —— 与
   `spec/source-budget.md:78-80` 拒绝「受检面开关」同理由。本闸 6 个包、两百多个文件，全量扫描是秒级，
   拿不到速度、只拿到一个绕过口。
2. **不做 `managed` 渐进标志**：ZCode 那个形态（存量先 `managed: false`、迁移完再 `true`）服务的是
   **已有不合规存量**的场景。本仓现状**全合规**（实测），此刻加一个全 `true` 的标志**不承载任何信息**
   —— 那是本仓明令不要的装饰（`CLAUDE.md` 「不铺空壳」）。等真有不合规存量再引入。
3. **不做「锁定唯一构造点」**：它需要**逐条红线指定一个符号**（哪条红线、哪个符号只能在哪构造）。
   本仓现有的「单一来源」不变量**各自已有 spec 与判据**（版本头 → `spec/jsonl-io-discipline.md`；
   体积账本 → `spec/source-budget.md`；派生索引装配点 → `spec/no-second-truth.md`），
   再加一条**没有指定靶子**的泛化规则就是空壳。本条**如实登记不做**，不是遗漏。
4. **不查「依赖声明一致性」**：`cli` 在 `src` 里 import `@daluo/core` / `@daluo/server`，但
   `packages/cli/package.json` 只在 `devDependencies` 里列了 `@daluo/core`（没列 `@daluo/server`）——
   看着像违规，**其实不是**：`scripts/build.ts` 把 `@daluo/*` workspace 包**inline 进单文件**
   （该文件头部「外部化策略」节逐字写明），运行时不从 npm 装它们。据此判违规会**假报** ⇒ 不做。
5. **不扫 `test/`**：测试可以自由跨包取材（`packages/core/test` 里 import `@daluo/core` 是常态），
   架构规则管的是**产物面** `src/`。与 `spec/source-budget.md:88-89` 不扫 `test/` 同一取向。
6. **不改任何既有源文件**：本片**零源码位移** —— 只新增 3 个文件 + 在 `package.json` 的 `scripts` 里加一行。

## Testing Decisions

判据落点：`packages/core/test/scripts/architecture.test.ts`（照 `source-budget.test.ts` 的形态：
**跑真脚本断言退出码** + **动态 import 调纯函数断言判定**）。★ 标最关键的，共 **14 条**：

1. ★ **真树上零违规**：`node scripts/check-architecture.ts` ⇒ 退出码 `0`，且自报「已扫 N 个包 / M 条包级边
   / K 个源文件」（防「空集上的真命题」）。
2. ★ **注释不产生边**（决策 3 的判据）：合成样本（注释里写 `@daluo/core`、真 import 是 cordis）**加上**
   真源码（`打包级边(仓根)` 里不许有任何 `from === to` 的自我边 —— `packages/core/src/index.ts:2` 的注释
   里就写着 `@daluo/core`）。这条钉的正是「剥注释」这件事**在真源码上**成立。
3. ★ **正例对照**：真源码里抽得出 ≥ 5 条 `@daluo/*` 包级边，且其中有一条是 `core` 的 `./internal`
   （说明 P3 的输入非空、抽取器没返空）。
4. ★ **P0 未声明层**：目标端 / 来源端任一侧不在 `layerOrder` ⇒ 违规，且点名。
5. ★ **P1 层序越界**：上行违规、下行合规；并证明它与 P0 是**两条不同的判定**（未声明层不产生 `layer-order`）。
6. ★ **P2 成环**：`a → b → a` 判定为环并打印路径；合取判定里也带环。
7. ★ **P3 深导入**：读**真** `exports` 表 —— `@daluo/core/internal` 合规、`@daluo/core/src/foo` 违规
   （同一份表两种结果）。
8. ★ **P4 禁用依赖**：`effect` 命中；`@effect/core` 也被 `@effect` 前缀拦；`zod` 不报。
9. ★ **P5 策略被无声松动**（纯函数）：删包 / 删禁用依赖而无 note ⇒ 违规；**留了对应 note ⇒ 放行**；
   **note 的 target 对不上仍算松动**；收紧（新增包 / 新增禁用依赖）自由；无上一版 ⇒ 跳过。
10. ★ **P5 的接线真跑过**（真 git fixture 仓，旧策略已提交）：删掉唯一一条禁用依赖而不留痕 ⇒ 退出码 `1`
    且输出含 `policy-relaxed`；补上对应 note ⇒ `0`。**这条钉的是「闸真的去读了 `HEAD` 那一版策略」**：
    少了它，「把 `读HEAD策略()` 换成 `undefined`」这种改动会**静默让棘轮失效**。
11. ★ **内建自检不是空话**：注入一个「永远判无违规」的坏判定 ▶ **必须**报 `ok:false` 且给原因
    （否则闸里那句「自检没红 ⇒ `exit 2`」永远不可能触发）。
12. ★ **扫描面塌陷 ⇒ `exit 2`**：在一个只有一份源文件的 fixture 目录里跑闸 ⇒ 闸门失效，
    **不是**「检查通过」。
13. ★ **fixture 仓里真跑退出码**：合规 fixture ⇒ `0`；往里加一条 `core → server`（上行）⇒ `1` 且含
    `layer-order`（纯函数之外的端到端证据）。
14. **层号**：声明过的包给出下标、没声明的给 `undefined`（P0 的底座）。

**闸自身要自证能失败**：第 11 条就是它 —— 内建自检**每次运行都跑**，把「违规样本 ⇒ 变红」变成闸的
**启动条件**，而不是一份口头记录。

## Out of Scope（本片不排，附理由）

- **`G10-29` 巨石账本化 / 拆 `server.ts`**：那是体积的**治理动作**，本闸只提供依赖方向的**边界**。
- **`G10-09` 分片覆盖率门 + 重复度门**：覆盖率与结构重复，与本闸正交。
- **「唯一构造点」的泛化规则**：见边界第 3 条 —— 需要先有指定的靶子。
- **包内**依赖方向（真相路径 vs 派生索引）：已由 `spec/no-second-truth.md` 覆盖。
- **`--changed` / `managed`**：见边界第 1、2 条。

## 演进

- **2026-10-12（本片）**：`G10-04` + `G10-12` 合成一片落地 —— `scripts/architecture-policy.json`
  （层序 + 禁用依赖 + 松动流水）+ `scripts/check-architecture.ts`（P0–P5 + 退出码 0/1/2 + 内建自检
  + 扫描面下限 + 对照 `HEAD` 的棘轮），接进 `npm run check` 的 `check:architecture`。
  **跨包依赖方向**这件事第一次有闸（此前 `spec/no-second-truth.md:166` 明确把它排除在外）。
  **零源码改动**：只新增文件 + `package.json` 一行。判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。
