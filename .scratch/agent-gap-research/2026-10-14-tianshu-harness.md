# Tianshu-harness（天枢）设计深读：Meridian 代码图 / `repo_graph`（2026-10-14）

> 对象：`/Users/zhangzhi/Documents/myproject/Tianshu-harness`（`tianshu-tui` 3.15.0，HEAD `cfeaceaa` 2026-09-06）
> 口径：窗口内**零提交** ⇒ 只做设计深读 + 逐条核 daluo 旧结论。两侧仓库只读，未改任何被 git 跟踪的文件。
> 聚焦：`src/repo/`（19 文件 / 4,148 行，实测 `wc -l`）+ 它的消费面（`repo_graph` / `related_tests` / 两个 hook / `<codebase-index>`）。

## 0. 更新量盘点

- **提交 0**：`git log -1` = `cfeaceaa 2026-09-06 23:21`（v3.15.0 打包 `latest.json`），窗口内无新 commit ⇒ 「变了什么」无内容可记。
- 本轮实读：`src/repo/` 19 文件全过一遍（重点 9 个）；另读 `src/tools/repo-graph.ts`(170)、`src/tools/related-tests.ts`(209)、`src/tools/repo-map.ts`、`src/agent/hooks/meridian-hook.ts`(26)、`src/agent/hooks/import-graph-predict-hook.ts`(43)、`src/bootstrap.ts:699-707`（装配门）。
- 测试密度：`src/repo/__tests__/` **20 文件 / 202 个 `it()`**（`rg -c` 实测）——旧审计「代码图 17 cases」的记账已过时。
- 与旧审计篇（`E-tianshu-source-map.md`）差异：旧篇 §1.2 `repo/` 只 6 行、§2#11 一行，记的是「DB + 传播激活 + 框架抽取 + Physarum + surgical-shaper」五件事；本轮把**增量契约 / 置信度三态与乘子 / impact 与测试推断 / 删除文件复活 / 后台回填 / 行为加权**六条读到行号级，并逐条对 daluo 现状实测核过。

## 1. 旧结论核对（`spec/code-graph.md` 的上游表 + 拿来/不拿）

| 旧结论 | 是否仍成立 | 本轮证据（天枢侧） |
|---|---|---|
| `repo_graph` 三模式 `graph/impact/flow` | ✅ | `src/tools/repo-graph.ts:7-12`（入参类型含 mode 枚举）、`:56-66`（三分支派发：graph→`indexer.query`，impact→`executeImpact`，flow→`executeFlow`；后两者在 `:96-170`） |
| web-tree-sitter → SQLite `.rivet/meridian.db` | ✅（比旧记的多） | `meridian-db.ts:189`（库落点）、`:191-198`（WAL + `journal_size_limit=64MB` 上限 + `migrateToV1/V2`） |
| 按 content hash 增量失效 | ✅ | `meridian-parser.ts:84`（hash）、`meridian-indexer.ts:179-185`、`meridian-db.ts:233-241 needsParse` |
| calls 边标 `inferred`/`ambiguous`（无类型解析，只能同名匹配） | ✅ 但**不完整**（见 F4） | `meridian-parser.ts:129-152`（同文件 → `extracted`）、`meridian-indexer.ts:334-346`（跨文件同名） |
| 配套 `repo_map` 自述分工 | ✅ 逐字 | `src/tools/repo-map.ts:144`：「看文件树用 repo_map；看结构关系（imports/calls、爆炸半径）用 repo_graph」 |
| 不拿 tree-sitter/wasm | ✅ 仍成立（补证） | `meridian-indexer.ts:17-24`：它自己也只有 3 个 wasm（ts/py/go），rust/java 是**明确后置** |
| 不拿 LSP 路线 | ✅ 仍成立 | `docs/meridian-architecture.md`「迭代方向」第 2 条 LSP 集成是**未做**的设想，全仓无实现 |

**结论：六条旧结论无一过期。** 本轮新增的东西全在旧篇没读到的那几层（下节）。

## 2. 发现表（每条四段：上游证据 / 设计要点 / daluo 现状实测 / 判决 + 落层）

### F1 新鲜度由 hook + per-file `needsParse` 维持，不是「人工跑一次脚本」

1. **上游证据**：`src/agent/hooks/meridian-hook.ts:16-23`（`read_file` 成功 → `indexFile`；`write_file`/`edit_file` 成功 → `invalidateFile` + `recordEdit`）；`src/repo/meridian-db.ts:233-241`（`needsParse(path, hash)`：查 `files.content_hash`，不等 → 需重解析）；`src/repo/meridian-indexer.ts:166-185`（读盘 → sha256 前 16 位 → `needsParse` 假则只 `recordAccess` 早退）。
2. **设计要点**：新鲜度的**唯一真相是内容 hash**；命中时区分两种语义——读只记访问，写走 `invalidateFile` **强制重解析**并重建 framework / tested_by / calls 三类边（`meridian-indexer.ts:234-261`，注释明写这三处都是 review 抓出来的「热更新静默掉边」）。代价：每次 read/write 付一次 sha256，且 `available` 门（`:171-174`）排在最前，DB 不可用时**不读盘**。
3. **daluo 现状（实测）**：`repo_graph` 读侧只校验**版本**，没有陈旧检测——`packages/core/src/agent/tools/repo-graph.ts:31-48` 只比 `index.version`；`packages/core/src/agent/code-graph.ts` 全文件无 mtime / 盘上重比；`spec/code-graph.md:55` 自述「工具只做**记录比对**」，但实现里**没有任何记录比对**（`rg "陈旧" spec/code-graph.md` 仅此一处自述）。建索引只有一条通路：agent 自己跑 `node scripts/code-graph.ts`（`CODE_GRAPH_PROMPT`，`packages/core/src/agent/system-prompt.ts:78-87`）。
4. **判决：真缺口**。落层：`core/agent`。daluo 已有现成落点——`packages/core/src/agent/file-gate.ts:16-20` 的 per-file `stamp{mtimeMs,slice,dirty}` 在 dispatch 层已跟踪「我方 write/edit 后内容已非上次 read」，编辑后把索引标脏是**同一处**的顺手套。

### F2 `impact` 模式 + 测试推断（同一条链上的两个查询面）

1. **上游证据**：`src/repo/meridian-impact.ts:18-83`（反向 BFS，`maxHops` 默认 3，第 1 层进 `direct`、2+ 层进 `transitive`，沿路命中测试文件就进 `tests`；末尾再补 co-edit 邻居里的测试）；`meridian-indexer.ts:318-326`（`buildTestEdges` 落 `tested_by` 边）；`meridian-impact.ts:95-113`（`inferTestedByTargets`：按**基名约定**——`src/__tests__/foo.test.ts` → `foo.*` 的非测试文件）；`src/tools/related-tests.ts:157-206`（独立工具，优先走 SQL，取不到再回落硬编码路径启发式）。
2. **设计要点**：「改这里波及谁」与「该跑哪些测试」共用一张反向图，测试识别**两条腿**：显式 `tested_by` 边（命名约定推断）**加**反向可达路径上的测试文件（结构性），再加 co-edit 行为邻居兜底。代价：命名约定推断有假阳（同名文件多时会误连），因此 `related_tests` 保留无索引时的启发式回落而不是报错。
3. **daluo 现状（实测）**：`queryWhoImports` 只有**直接**引用方（`packages/core/src/agent/code-graph.ts:195-212`），无传递闭包；索引里**没有测试概念**（`rg "related_tests|tested_by" packages spec scripts` 零命中）；`spec/code-graph.md` 的四查询表里也没有 impact。全仓唯一的「跑相关测试」表达是一句提示词（`spec/a2-plan-goal.md:36`）。
4. **判决：真缺口**。落层：`core/agent`（`code-graph.ts` 查询面 + `repo-graph` 工具一个 `query` 分支）。注意 daluo 的 `who-imports` 已有「按 (path,spec) 去重」的教训（`:203-205`），传递闭包要复用同一去重口径，否则影响面再次虚报。

### F3 `flow` 是**符号级**双向 BFS，且限「未命名桥 ≤1」

1. **上游证据**：`src/repo/meridian-indexer.ts:42-119`（`queryFlow`：seed 必须是命名符号，双向 BFS，`maxHops` 默认 4；路径允许穿过至多 `maxBridges`（默认 1）个未命名节点；命中带 `hops` 与 `bridges`，同符号多路径保留桥更少的）；`:66-69`（`isUnnamedSymbolId` = id 以 `:*:0` 结尾——文件级占位节点）；`src/tools/repo-graph.ts:96-135`（flow 输出按跳数排列并标注桥数）。
2. **设计要点**：一套边表同时装**文件级**（imports 边指向 `file:*:0` 占位）与**符号级**（calls/contains 指向 `file:sym:line`）两类关系，于是「从某个函数出发它被谁用、又用到谁」能在同一图里走；「限桥」比「禁桥」实用（符号级链路必然经过文件级占位），比「不限」可控（否则退化成文件级 BFS）。代价：桥数上限是启发式旋钮，穿过 2 个以上占位的链路会**查不到**且不报「可能有更多」。
3. **daluo 现状（实测）**：`queryFlow` 虽以符号名起步，但**立刻退化成文件级**——起点取「定义该符号的文件」，之后只沿 `queryModule().deps` / `queryWhoImports()`（文件→文件 import 边）扩散（`packages/core/src/agent/code-graph.ts:233-279`）；无 calls 边、无占位节点、无跳数/桥数概念。索引 schema 只有 `symbols` + `imports` 两类（`:35-56`）。
4. **判决：真缺口（与既有 `G1-44` 同族，建议作为它的补强而非新条目）**。落层：`core/agent`（schema 加 `calls`/占位 + 查询面）；索引器侧 `scripts`。

### F4 置信度不只是标注：三态 + **乘子**，进图排序

1. **上游证据**：`src/repo/meridian-types.ts:5-11`（`EdgeConfidence = extracted|inferred|ambiguous`，乘子 `1.0/0.7/0.4`）；`src/repo/meridian-graph.ts:36-53`（传播时 `addition = decay^hop × edge.weight × confMult`，反向边再 ×0.7）；`meridian-indexer.ts:334-346`（跨文件同名：**唯一命中 → `inferred`；多命中 → 全落边 + 全标 `ambiguous`**，不是二选一、也不是丢掉）。
2. **设计要点**：三态把「编译器能证的」「同名推的」「同名多解」分开，并且**不丢多解**——让传播打分去裁决（`Math.max` 取最强路径），代价是 ambiguity 多时图会变宽（该实现靠 `maxHops` + token 预算兜住）。这是它「无类型解析」这一劣势的诚实补偿。
3. **daluo 现状（实测）**：schema 里有 `confidence: 'resolved'|'ambiguous'`（`packages/core/src/agent/code-graph.ts:45`），构建时也会诚实降级（`:137-145`「resolved 指向索引外 ⇒ 清掉 + 标 ambiguous」），但**没有任何消费方**——`queryFlow`/`queryWhoImports`/`queryModule` 都不读它，排序里没有权重（`:195-212`、`:233-279`）；工具侧只在 `stats` 里数了一遍 resolved 条数（`tools/repo-graph.ts:52-55`）。
4. **判决：真缺口（小）**。落层：`core/agent`（查询面）。daluo 的解析质量本就更高（真编译器 API，能跟 tsconfig paths），所以这条的价值**不是补精度，而是补表达**：amb 边目前与 resolved 边在输出里完全同权，读者无法区分「编译器证过的依赖」与「拼字面量猜的」。

### F5 首次查图触发 on-demand 后台回填（覆盖度自愈）

1. **上游证据**：`src/repo/meridian-backfill.ts:1-17`（模块头：懒建只覆盖 agent 读过的文件，本模块在 `RIVET_MERIDIAN_BACKFILL=1` 启动或**首次 `repo_*` 工具 on-demand** 时把全项目喂进同一 indexer）；`:121-126`（门：`lean` 档或 env=0 整体关，`startup` 还需 env=1）；`:152-172`（每批 20 文件 + 批间 `setTimeout(0)` 让出事件循环 + 总量上限 2000 + 失败单文件不阻塞）；`:62-99`（枚举：`git ls-files --cached --others --exclude-standard` 3s 超时 → 失败回落有界 `readdir`）；`:101-111`（按 mtime 新→旧排序）。触发点：`src/tools/repo-graph.ts:53`、`src/tools/related-tests.ts:180-183`。
2. **设计要点**：把「图不完备」从**系统性缺陷**降级为**暂时状态**：懒建保证不失灵，回填保证几分钟内变全；hash 幂等使回填与懒建重叠是零成本；调度纪律（批量 + 让出事件循环 + 上限 + mtime 优先）保证不卡 TUI/sidecar。代价：默认只在「首次用图」时回填，用户若从不查图则永远只有懒建覆盖。
3. **daluo 现状（实测）**：没有回填/自动建图通路——建索引入口只有 `scripts/code-graph.ts` 的 CLI（`:212` 定义 `main()`、`:236` 调用）；`packages/core/src/**` 内除 `code-graph.ts:104` 的 `buildCodeGraph` 定义外**无第二个引用**（工具与 agent 循环都不建图），真调用点只在脚本与测试里。索引不存在时工具回可行动错误（`tools/repo-graph.ts:33-36`）。既有记账把这条记为「需手工建索引」（`TODO.md:1325 G1-44`、`TODO.md:1492 G4-49`）。
4. **判决：真缺口**。落层：`core/agent`（触发位）+ `scripts`（枚举/哈希复用现成件）。**注意本仓约束**：索引器要 `typescript`（根 devDependency，`spec/code-graph.md` 决策 1），所以「自动建图」不能直接搬——要么由工具提示后由 agent 跑脚本，要么接受索引器只在 dev/CI 面自动跑的边界。

### F6 删除文件：跨文件入边「复活为 pending 占位」而非静默断裂

1. **上游证据**：`src/repo/meridian-indexer.ts:119-141`（`reviveDeletedFile`：把指向该文件符号的入边**重定向到 `file:*:0` 文件级占位**，返回复活条数；再把 symbols/出边清空、`contentHash` 置空逼下次重解析）、`:284-291`（`removeFile` 出口）；`meridian-db.ts:248-251`（删边用 `GLOB` 而非 `LIKE`——LIKE 把 `_` 当单字符通配，会误删同名文件的边）。
2. **设计要点**：不变量 = **依赖关系不许静默断裂**。文件删了，结构上「曾经有人依赖它」仍然可查（占位边 + 反向 GLOB 命中），文件回来时按名字重建精确边。
3. **daluo 现状（实测）**：索引是**每次全量重扫重建**（`scripts/code-graph.ts:173-215`：`collectFiles` → `buildCodeGraph(prev)`），盘上文件消失则条目自然消失，**没有 pending 概念、也没有需要**；`who-imports` 的空结果会明说「没有」（`tools/repo-graph.ts` 叶节点分支 + 测试 `repo-graph.test.ts:133`）。
4. **判决：不适用（上游特有形态）**——增量式单文件失效才需要 pending 复活，本仓的全量重扫模型天然一致；它的**原则**（不许静默断裂）本仓已有等价铁律（错误必须可行动、不许静默当空，`spec/code-graph.md` §Testing 判据 5）。落层：无。

## 3. 真缺口建议（按价值排序；每条含可直接贴进 `TODO.md` 的一句话）

1. **索引陈旧无检测、编辑后不失效**（F1）——价值最高：`repo_graph` 的全部承诺（引用带 `文件:行号`、闸可验）都建立在索引新鲜的前提上，而当前**索引陈旧时工具照样返回旧行号**，且 `spec/code-graph.md:55` 已自述要做记录比对。
   `- [ ] **G1-xx `repo_graph` 索引陈旧检测（编辑后标脏 + 查询前比 hash）** —— 现状：无（`packages/core/src/agent/tools/repo-graph.ts:31-48` 只校验 version，`spec/code-graph.md:55` 自述的「记录比对」未实现 ⇒ 会话内改完文件再查图会静默返回旧行号）；建议：`file-gate.ts:16-20` 已有的 per-file `stamp` 在我方 write/edit 后把索引标脏，查询前对盘上内容重比（不一致 → 可行动错误并列出改动文件 + 重跑命令）；来源：Tianshu `src/repo/meridian-db.ts:233-241`、`src/agent/hooks/meridian-hook.ts:16-23`、`src/repo/meridian-indexer.ts:234-261`；落 `core/agent`。`
2. **影响面只有直接层、没有「该跑哪些测试」**（F2）
   `- [ ] **G4-49 续 `repo_graph` impact 模式：传递影响面 + 应跑测试** —— 现状：有（浅）`who-imports` 仅直接引用方、索引里没有测试概念（`packages/core/src/agent/code-graph.ts:195-212`；`rg "related_tests|tested_by" packages spec scripts` 零命中）；建议：反向 BFS 有界（direct / transitive 分层）+ `tested_by` 边（命名约定 `foo.test.ts ↔ foo.*`）与反向可达路径上的测试文件并集；来源：Tianshu `src/repo/meridian-impact.ts:18-113`、`src/tools/related-tests.ts:157-206`；落 `core/agent`。`
3. **`flow` 起步即退化为文件级**（F3）
   `- [ ] **G1-44 续 `flow` 升级到符号级（calls 边 + 未命名占位 + 桥上限）** —— 现状：有（浅）`flow` 以符号名起步但立刻退化为文件→文件 import BFS（`packages/core/src/agent/code-graph.ts:233-279`），无 calls 边/占位节点/跳数；建议：索引 schema 增 `calls` 边与 `file:*:0` 文件级占位，双向 BFS 命中带 `hops`/`bridges` 且限桥 ≤1；来源：Tianshu `src/repo/meridian-indexer.ts:42-119`、`:66-69`、`src/repo/meridian-db.ts:248-251`；落 `core/agent` + `scripts`。`
4. **边置信度无人消费**（F4）
   `- [ ] **G1-44 续 置信度三态进输出（resolved/ambiguous 升为 extracted/inferred/ambiguous）** —— 现状：无消费方（`packages/core/src/agent/code-graph.ts:45` 记录、`:137-145` 诚实降级，但 `queryModule/queryWhoImports/queryFlow` 都不读，仅在 `tools/repo-graph.ts:52-55` 的 stats 里数条数）；建议：`module`/`who-imports` 输出标注边的置信度（先只标注、不引入排序乘子，避免改变既有输出口径）；来源：Tianshu `src/repo/meridian-types.ts:5-11`、`src/repo/meridian-graph.ts:36-53`；落 `core/agent`。`
5. **建图仍需人工跑脚本，图不完备是系统性状态**（F5）
   `- [ ] **G4-49 续 索引覆盖度自愈（首次查图的可行动提示 → 触发建图）** —— 现状：无（建索引只此一途：agent 自己跑 `node scripts/code-graph.ts`；`packages/core/src/**` 除 `code-graph.ts:104` 的 `buildCodeGraph` 定义外无调用点（工具与 agent 循环都不建图）；缺索引回可行动错误 `tools/repo-graph.ts:33-36`）；建议：**不搬「自动全项目回填」**（本仓索引器依赖根 `typescript` devDep，见 `spec/code-graph.md` 决策 1），只做「首查提示 + 按 mtime 新→旧排序的候选清单」这类零运行时依赖的半边；来源：Tianshu `src/repo/meridian-backfill.ts:101-111`、`:152-172`；落 `core/agent`。`

## 4. 查了但不是缺口（防下次重复劳动）

- **tree-sitter / 多语言索引**：不拿的理由仍成立，且本轮拿到新补证——天枢自己的语言门也只放行 ts/py/go 三个 wasm，rust/java 是**明确后置**（`meridian-indexer.ts:17-24` 的注释直接写了「不为凑语言数引入新依赖」）。daluo 单语言 + 真编译器 API 的选择没有需要改的地方。
- **SQLite / schema 迁移 / WAL 上限 / 原生二进制自愈**：`meridian-db.ts:816-880`（v1 清脏行、v2 清过期行）、`:195-197`（`journal_size_limit` 防 -wal 涨到 376MB）、`native-resolver.ts:1-70`（缺 native 时启动自愈下载 + `.fetch-failed` 新鲜窗口）。**形态不同**：本仓索引是可丢弃 JSON（删了重建即自愈），没有数据要迁移；语义版本那一半本仓已有等价物（`CURRENT_INDEX_VERSION` 兼作解析语义版本 + 读侧同校验，`code-graph.ts:78`、`tools/repo-graph.ts:39-45`）。**唯一值得记的边界**：天枢为此付出了「native 装不上就整块能力不可用」的代价（`meridian-db.ts:200-212` 的 `createNullDb` 降级 + `available` 门），本仓零运行时依赖的选择避开了这条。
- **Physarum 黏菌引擎 / 信息素 / co-edit 行为加权**（`physarum-engine.ts` 465 行、`meridian-behavior.ts:70-90` 的三项 boost）：`spec/agent-parity-roadmap.md:85` 已裁定「信息素」是上游特有术语（`G8-05`），本仓对应能力是决策点 + 守卫 + 事件留痕。本轮补一条更硬的理由：**这套 boost 的落点是「排序输出」，而本仓 `repo_graph` 输出的是枚举而非打分排序**（`queryModule/queryWhoImports/queryFlow` 都无 score 字段）——没有分数要调，权重体系就无消费方。⇒ 只有 F3/F4 落地（出现排序）后重议。
- **`surgical-shaper` 上下文整形**（`repo/surgical-shaper.ts:1-14`：总量上限 + per-file ≤20% + 测试 ≤15% + 低置信诚实标注）：它是给**检索式取码**（语义/分块检索）做整形的，本仓没有这条入口（`spec/code-graph.md` Out of Scope 已把符号级语义检索单列）⇒ 无消费方，不立项。
- **框架特化抽取（Express routes + JSX children）**（`meridian-framework.ts:82-206`）：本仓无 JSX（`rg --files -g '*.tsx'` 零命中）；HTTP 路由是**一个 193 行的声明式路由表**（`packages/server/src/routes.ts`，handler 名就在表里）⇒ 「谁处理这个端点」用一次单文件 grep 就够，不值得为它加一层抽取与一套置信度。
- **`<codebase-index>` 常驻注入**（`repo/codebase-index.ts:1-14`：A 类事实落库、B 类注入时计算、每条持久事实带 `verifiedAtCommit`）：`spec/code-graph.md` Out of Scope 已否「常驻注入」；本轮只是**记下它的三分法**（`codebase-index.ts:141-166` 的 `seedModuleSummaries` + 头来源 `CLAUDE.md` 表格），若将来真要做「进会话就带项目认知」，这是可直接借的形态。
- **`import-graph-predict-hook`（读文件后预测 top-5 前向依赖）**（`src/agent/hooks/import-graph-predict-hook.ts:22-42`，配 `RIVET_SPEC_OBSERVE=1` 观察臂）：本仓有 read 去重门（`file-gate.ts:80-95`：同窗口 + 未变 + 非 dirty → dedupe stub），但**没有 prewarm 通路**（`rg -i prewarm packages/core/src` 只命中 `turn-heartbeat.ts:6` 描述上游流水线的注释）⇒ 预测了出来也没处用，不入账，只记在「值得借」。
- **MeridianDb 兼作学习/遥测库**（`bootstrap.ts:525-654` 把 team wave 遥测、bandit 状态、免疫记忆、错误笔记本全落进同一个 SQLite）：与本仓「事件日志是唯一真相、其余皆派生索引」（`spec/derived-index.md`）**有意分叉**，且本仓这条是明文裁定。不改。

## 5. 值得借的设计（哪怕不新增条目）

1. **best-path 取最大，不求和**：`scores.set(target, Math.max(existing, addition))`（`meridian-graph.ts:39`、`:51`），同一文件被多路命中只取最强路径——防 hub 爆分、排序可复现；反向边再乘 0.7 表达「谁用我 < 我用谁」的强度差。若 F3/F4 落地出现打分，这条是**排序不炸的自证方式**（对照本仓 `flow` 现在完全不排序、用 `path.localeCompare` 保确定性）。
2. **一套边表装两个粒度**：文件级关系指向 `file:*:0` 占位符（`meridian-indexer.ts:66-69`），反向查询用 `GLOB file:*` 仍命中；删除文件时把入边重指到占位（`:125-141`）。这是「文件级 ↔ 符号级」共存的最小改造路径，也是 F3 建议里 schema 复用的根据。
3. **限桥（`maxBridges=1`）而不是禁桥/不限桥**（`meridian-indexer.ts:42-52`，自述吸收 CodeGraph 的 `MAX_BRIDGE=1`）：符号级链路必然穿过文件级占位，一个可调的桥数上限比二选一更贴近真实图。
4. **反过度抽取不变量**：正则框架抽取**只在目标名能在已知符号表里解析时才发边，且一律标 `inferred`**（`meridian-framework.ts:3-17`、`:74-81`）——宁可少一条边，不造一条假边。与本仓「不许假装 resolved」（`code-graph.ts:137-145`）同形，F4 落地时可直接复用同一判据（**先降级/先标注，再谈消费**）。
5. **降级前置 + fail loud 并存**：`available` getter 的注释把「先摸一次 lazy conn 再判」写成 load-bearing（`meridian-db.ts:217-231`），`indexFile` 在**读盘/hash 之前**就早退（`meridian-indexer.ts:171-174`）；同时打包件原生库损坏时**重抛**而不是降级（`meridian-db.ts:200-202` 的 `ESQLITE_BUNDLE_BROKEN`）。一句话：**别为没人消费的产物做昂贵工作；但也别把「装坏了」伪装成「能力关了」。**
6. **后台回填的调度形状**（若要 F5）：每批 20 文件 + 批间 `setTimeout(0)` + 总量上限 + **mtime 新→旧排序**（最近改动的文件最可能被用到）+ `git ls-files`（3s 超时、gitignore 感知）失败回落**有界** `readdir`（`meridian-backfill.ts:27-36`、`:62-111`、`:152-172`）。这套形状与本仓既有的「闸必须真跑 + 退出码分档」纪律同族，可直接照用。
7. **剥注释保行号**：正则抽取前先 `stripComments`，块注释被丢弃但**换行原样保留**，以免下游行号整体错位（`meridian-framework.ts:47-58`）。本仓「引用必须可验」的承诺意味着任何文本变换都要带这条不变量。
8. **可索引判定单一来源**：`isMeridianIndexablePath` 被懒建与后台回填**共用**（`meridian-indexer.ts:30-40` 注释：「防两处规则漂移」）——两条入口同一判据，这正是本仓 `check-*` 闸与注册表在做的事，写 F5 时要照这个形状。

## 附录：复现命令（只读）

```bash
# 规模与测试密度
wc -l /Users/zhangzhi/Documents/myproject/Tianshu-harness/src/repo/*.ts
rg -c "^\s*it\(" /Users/zhangzhi/Documents/myproject/Tianshu-harness/src/repo/__tests__/*.test.ts
# 三模式与入口
sed -n '1,170p' /Users/zhangzhi/Documents/myproject/Tianshu-harness/src/tools/repo-graph.ts
sed -n '160,300p' /Users/zhangzhi/Documents/myproject/Tianshu-harness/src/repo/meridian-indexer.ts
# daluo 侧现状
sed -n '31,48p;99,139p' /Users/zhangzhi/Documents/myproject/daluo/packages/core/src/agent/tools/repo-graph.ts
sed -n '195,279p' /Users/zhangzhi/Documents/myproject/daluo/packages/core/src/agent/code-graph.ts
```
