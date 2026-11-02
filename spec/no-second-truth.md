# 没有第二真相 No Second Truth — 派生索引不被真相路径读取（C5 的机械守卫）

> 状态：**accepted（本片落地 C5 的首个机械守卫：依赖方向）**。
> 本文给 `spec/derived-index.md` 的 **C5** 落一个**可执行**的守卫：**真相路径沿 import 图的
> 传递闭包不得触达派生索引**。约束本身早已写在 `derived-index.md`；本文补的是「谁来拦」。
> 实现落 `packages/core/test/no-second-truth.test.ts`（纯测试片：**零源码改动**）。

## Problem Statement

三原则①「**会话真相 = 事件日志**」（`spec/event-log.md:4`）。`spec/derived-index.md` 是
「事件真相 vs 派生索引」的**唯一裁定处**，其 **C5**（`:74-78`）写明：

> **C5 不被真相路径读取：fold / snapshot / compaction / 决策链概不读索引**
> 索引只能被**检索与展示**消费。违反后果：索引损坏会污染会话状态，且「日志全量重放即真相」不再成立。

C5 **只有约束、背书与理由，没有判据**：`derived-index.md` 全文 134 行，C1–C7 七条约束
**没有一条带对应的测试或闸**（该文件状态行自陈「边界定义；**非功能 spec，无实现**」）。

⇒ 现状是 **C5 靠人自觉**。谁给 `fold.ts` 加一行 `import { SessionIndex } from './search-index.ts'`，
今天不会有任何东西拦下来；等到某天索引损坏（C1 明文允许它「**可丢弃**」）污染了会话状态，
才会发现「日志全量重放即真相」已经不成立——而那正是 C5 要防的事。

**实测现状（2026-10-09，本片勘察，探针见 `.scratch/g3-35-2026-10-09/probe-closure.mjs`）**：
C5 在**运行时是成立的** —— 9 个真相路径根的合并传递闭包共 **19 个模块**，与派生索引
**零相交**（连 `import type` 都没有）。**缺的不是性质，是判据。**

反面证据同批实测到手（证明「不是谁都干净，所以这条守卫有活干」）：

| 模块 | 传递闭包 | 触达派生索引 | 判读 |
|---|---|---|---|
| `session/event-log.ts` | 16 | 无 | 会话状态真相路径 ✓ |
| `session/fold.ts` | 16 | 无 | 同上 ✓ |
| `session/compaction.ts` | 16 | 无 | 同上 ✓ |
| `agent/policy.ts` | 16 | 无 | 权限面，不决定会话状态 |
| `agent/runner.ts` | **114** | **有**（经 `project-paths.ts`） | **装配点**，天然要触达一切 |
| `workspace/snapshot.ts` | **20** | **有**（经 `project-paths.ts`） | 影子 git，属 `G3-13` |

## 参考语义

逐条带出处：

- **三原则①**「会话真相 = 事件日志」—— `spec/event-log.md:4`。
- **派生的判别标准**（唯一一条）—— `spec/derived-index.md:41`：「**删掉它，会不会丢信息？**」
  丢掉 ⇒ 真相（红线禁止）；能全量重建 ⇒ 派生（允许，受 C1–C7 约束）。
- **C5 原文** —— `spec/derived-index.md:74-78`（见上引）。
- **首个（也是唯一）持久化派生索引** —— `spec/derived-index.md:97` 现状裁定：session_search 索引，
  按 C1–C7 施工，默认开启 + fail-soft。
- **已有的合法派生先例** —— `spec/derived-index.md:99`：`fold` 的进程内增量态、后台任务 registry
  （进程内运行态豁免，见 `spec/event-log.md:77-81`）；派生索引是它们的**可持久化**版本。
- **通用件与域适配的分层** —— `spec/derived-index.md:110-112`：
  `packages/core/src/search/derived-index.ts`（C1/C2/C3/C4）+ `search/gram.ts`（C7）是通用件，
  `packages/core/src/session/search-index.ts` 是域适配。
- **装配点**（唯一值 import 派生索引的地方）—— `packages/core/src/session/project-paths.ts:19`；
  装配函数 `resolveSessionIndex` 在 `:174-184`（`DALUO_SEARCH_INDEX=off` 关闭，缺省开启，fail-soft）。
- **`project-paths.ts` 自陈的定位** —— `:2`「daluo 项目布局约定（**单一来源**）…不是 CLI 专属」：
  它是**装配点**，不是真相路径——这正是它可以 import 派生索引、而 `fold.ts` 不可以的原因。
- **进程内运行态豁免** —— `CLAUDE.md` 原则①；`spec/event-log.md:77-81`：「`current` 是内存增量 fold
  结果，**不是**日志外的真相快照」，豁免的成立条件是「`current === foldSession(events)`，用测试证明」。

## Solution

### 决策 1：守卫形态 = **测试**，不是 `check:*` 脚本

落 `packages/core/test/no-second-truth.test.ts`。理由：本仓既有的**结构约束**守卫全在测试层
（`server/test/routes.test.ts` 的端点计数闸、`server/test/theme-tokens.test.ts` 的整圆配对闸、
`server/test/event-render-coverage.test.ts` 的事件渲染覆盖率闸），而 `scripts/check-*.ts` 那条链
管的是「源码形态 / 文档站 / 模板 / 源码预算」。依赖方向属前者。

副产品：**零源码改动** ⇒ 不需要碰 `package.json` 的 `check` 链、不进 `api:surface` 策展面、
也不会撞 `G10-05` 的巨石 ceiling。

### 决策 2：「真相路径」= **会话状态真相路径**的 9 个根（白名单 + 传递闭包）

```
session/storage/jsonl.ts        日志的行级编解码与校验
session/storage/log-io.ts       分片/尾部读取
session/storage/atomic-file.ts  原子写
session/event-log.ts            会话状态持有者（restore / append）
session/fold.ts                 状态 = fold(events)
session/compaction.ts           压缩（产生新事件 ⇒ 改状态）
session/recovery.ts             恢复
session/context-budget.ts       预算（决定何时压缩）
session/reclaim-gate.ts         回收闸（决定是否压缩）
```

判据不是「这 9 个文件直接 import 了什么」，而是**它们沿 import 图的传递闭包**：
直接 import 干净不代表传递干净（`fold.ts → compaction.ts → context-budget.ts …`）。

**为什么恰好是这 9 个**：它们共同决定 `FoldedSession`（会话状态）的内容。C5 的后果句
（「索引损坏会**污染会话状态**」）说的就是这个面。

### 决策 3：「派生索引」= `packages/core/src/search/**` + `session/search-index.ts`

前者是通用件（`derived-index.ts` / `gram.ts`），后者是域适配（`derived-index.md:110-112`）。
写成**目录级**而不是枚举文件：`search/` 下新增文件**默认入面**（对齐 `check-source-budget.ts:75-77`
的「写成 glob 而不是枚举：**新包默认入面**」）。

### 决策 4：值与类型 import **一律算违规**

`import type { SessionIndex } from './search-index.ts'` 在运行时被擦除，本可放行。仍然判红，
理由有二：① C5 要的是「真相路径**不知道**索引的存在」，编译期耦合也是耦合（改索引的类型会
牵动真相路径的类型检查）；② 两档规则会给「把值 import 改成 type import」留一条安静的绕过口。
**一条规则，无例外。**

### 决策 5：三条**防塌陷**自证（空集上的「零违规」是真命题，不是检查通过）

对齐 `check-source-budget.ts:62-63` 与 `check-completeness.ts` 的「**扫描面塌陷当闸门失效**」：

1. **扫描面下限**：闭包模块总数必须 ≥ **15**（实测 19）。低于它 ⇒ 判「守卫自身失效」而不是通过。
2. **清单文件必须存在**：9 个根 + 派生索引清单里的每个文件都要 `existsSync`。否则一个错别字
   就能让闭包永远算不出触达（本仓已踩过同类：`G3-15` 的「引用不在基准」假报）。
3. **正例对照**：`project-paths.ts`（装配点）与 `session/search.ts`（检索消费方）**必须**各存在
   至少一条指向派生索引的边。它们缺席 ⇒ 说明检测器写坏了（永远返空），而不是「大家都很干净」。

### 决策 6：检测器自证（「规则必红过」内建在判据文件里）

闭包算法写成**可注入**的纯函数：`传递闭包(根, 读文件, 是派生索引)`。真判据用真源码目录跑；
另有三条用**内存假模块表**跑，塞一个违规 import ⇒ 必须报出触达（值形式与 `import type` 形式各一条）。

这与本仓「**新增闸必须附『塞违规样本 ⇒ 变红』记录**」同源（`G10-13`），只是这里把它做成了
**测试内的常规断言**，于是每次 `npm test` 都在重验检测器没坏。

## 边界（如实记：本片**不做**的部分）

- **不含 `agent/runner.ts`**（闭包 114 个模块）：它是**装配点**——装配整个 agent（含检索工具）
  就是它的职责，它经 `project-paths.ts` 触达 `resolveSessionIndex` 是**正常且必要**的。
- **不含 `workspace/snapshot.ts`**（闭包 20 个模块，同样经 `project-paths.ts` 触达）：它是**影子 git**
  （`spec/workspace-rewind.md`，`G3-13`），与「会话状态真相」不是一回事。
- **不含其它派生视图**（`title.ts` / `usage.ts` / `token-meter.ts` / `trajectory.ts` / `tree.ts` / `labels.ts`）：
  C5 的原文是「概不读**索引**」，而 `derived-index.md` 是「事件真相 vs 派生**索引**」的裁定处。
  这些视图算不算「第二真相」需要另一套界定（它们多数是**纯函数 + 事件**，不是可重建的持久投影），
  另立条目再说。
- **「决策链」不入根清单**（C5 点名的四处里唯一未覆盖的）：实测口径模糊——`agent/` 下
  `policy.ts`（16，干净）与 `runner.ts`（114，触达）行为完全相反，而「决策链」这个词同时盖得住两者。
  要覆盖得先把「决策链」界定到模块粒度，那是另一件事。
- **不覆盖 C1–C4 / C6 / C7**：本文只落 C5。C1（可丢弃、重建等价）与 C2（构建恒为全量）的可执行化
  是 `search/derived-index.ts` 自己的事（该件已有实现），另立条目。

## Testing Decisions

`packages/core/test/no-second-truth.test.ts`，7 条（全部 ★）：

1. **真相路径闭包与派生索引零相交**（真源码目录）：9 个根的传递闭包 ∩ 派生索引 = ∅，值与类型都算；
   失败时直接打印越界**边**（`谁 --(值/type)--> 谁`），不用从一列模块名反推是从哪绕进去的。
2. **扫描面下限**：闭包模块总数 ≥ 15 —— 防「解析器塌陷 ⇒ 空集上真命题」。
3. **清单自证**：根数**恰为 9**、清单里每个文件 `existsSync`、`search/` 目录下至少 2 个 `.ts`。
4. **正例对照**：装配点 `project-paths.ts` 与检索消费方 `search.ts` **各自**至少有一条指向派生索引的边
   （防「检测器永远返空」的假过）。
5. **检测器自证 —— 值 import**：内存假模块表里给 `fold.ts` 塞一条 `import { X } from './search-index.ts'`
   ⇒ 闭包必须报出触达，且该边标为**非类型**。
6. **检测器自证 —— `import type`**：同上，形式换成 `import type` ⇒ 同样报出，且该边标为**类型**（决策 4 的判据）。
7. **检测器自证 —— 目录级**：塞一条指向 `search/future-thing.ts`（**不在显式清单里**的新文件）的 import
   ⇒ 必须入面（决策 3 的判据）。

范式参照：`packages/server/test/routes.test.ts`（读源码文本 + 计数断言）、
`packages/server/test/theme-tokens.test.ts`（P6 后读 `packages/web/src/styles/page.css` 扫规则）。

> 第 5–7 条把「**检测器自己会不会坏**」也做成了判据：本仓的 `G10-13`（「规则必红过」）要求新增闸
> 必须附「塞违规样本 ⇒ 变红」的记录，这里干脆让**每次 `npm test` 都在重验**检测器还能抓住违规。

## Out of Scope

- C1–C4 / C6 / C7 的机械守卫（本文只落 C5）。
- **运行时**不变量检查（「跑起来时确认没读索引」）——依赖方向是**静态**性质，静态守卫足够；
  运行时那类归 `TODO.md` 的 `G8-11`（包自有的运行时不变量注册表）。
- 跨**包**的依赖方向（如 `cli` → `server`）：本片的「真相路径」全在 `packages/core` 内。
- 其它派生视图（见「边界」第三条）。

## 演进

- **2026-10-09（本片）**：C5 从「**写在 spec 里的约束**」变成「**每次 `npm test` 都会跑的守卫**」。
  本片不含生产代码改动——它交付的是**判据本身**：一条此前只能靠人自觉的边界，现在有人拦了。
  实现与判据同 commit；`TODO.md` 的 `G3-35` 勾选，来源记为 `D§19 C5`。
